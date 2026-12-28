import { eq, sql, and, inArray } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';

export interface PostExamAnalytics {
  examId: string;
  generatedAt: string;
  summary: {
    totalAttempts: number;
    submittedCount: number;
    pendingReviewCount: number;
    averageScore: number;
    medianScore: number;
    passRate: number;
    highestScore: number;
    lowestScore: number;
  };
  scoreSpread: { bucket: string; count: number }[];
  topicMastery: {
    topic: string;
    avgPct: number;
    strongCount: number;
    averageCount: number;
    weakCount: number;
    totalStudents: number;
  }[];
  hardestQuestions: {
    questionId: string;
    topic: string;
    type: string;
    promptPreview: string;
    correctRatePct: number;
    attempts: number;
  }[];
  speakingReviewQueue: {
    pending: number;
    processing: number;
    review: number;
    final: number;
    failed: number;
    flaggedCount: number;
  };
  typingSummary: {
    responses: number;
    avgWpm: number;
    avgAccuracyPct: number;
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function computePostExamAnalytics(examId: string): Promise<PostExamAnalytics> {
  const [attemptRows, resultRows, topicRows, questionRows, spokenRows] = await Promise.all([
    db.select({ id: schema.attempts.id, status: schema.attempts.status })
      .from(schema.attempts)
      .where(eq(schema.attempts.examId, examId)),
    db.select({
      total: schema.results.total,
      passed: schema.results.passed,
      status: schema.results.status
    })
      .from(schema.results)
      .where(eq(schema.results.examId, examId)),
    db.select({
      topic: schema.topicScores.topic,
      pct: schema.topicScores.pct,
      level: schema.topicScores.level
    })
      .from(schema.topicScores)
      .innerJoin(schema.attempts, eq(schema.topicScores.attemptId, schema.attempts.id))
      .where(eq(schema.attempts.examId, examId)),
    db.select({
      id: schema.examQuestions.id,
      topic: schema.examQuestions.topic,
      type: schema.examQuestions.type,
      bodyMd: schema.examQuestions.bodyMd,
      correct: schema.examQuestions.correct
    })
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.examId, examId)),
    db.select({
      status: schema.spokenAnswers.status,
      pointResults: schema.spokenAnswers.pointResults
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .where(eq(schema.attempts.examId, examId))
  ]);

  const submittedCount = attemptRows.filter(a => a.status !== 'in_progress').length;
  const scores = resultRows.map(r => Number(r.total ?? 0)).filter(n => Number.isFinite(n));
  const avg = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const passCount = resultRows.filter(r => r.passed).length;
  const pendingReviewCount = resultRows.filter(r => r.status === 'pending_review').length;

  // Score spread buckets (aligned with results summary: 0-19, 20-39, 40-59, 60-79, 80-100)
  const buckets = [
    { label: '0-19', min: 0, max: 19.999 },
    { label: '20-39', min: 20, max: 39.999 },
    { label: '40-59', min: 40, max: 59.999 },
    { label: '60-79', min: 60, max: 79.999 },
    { label: '80-100', min: 80, max: 1000 }
  ];
  const scoreSpread = buckets.map(b => ({
    bucket: b.label,
    count: scores.filter(s => s >= b.min && s <= b.max).length
  }));

  // Topic mastery
  const topicMap = new Map<string, { sum: number; strong: number; average: number; weak: number; n: number }>();
  for (const row of topicRows) {
    const entry = topicMap.get(row.topic) || { sum: 0, strong: 0, average: 0, weak: 0, n: 0 };
    entry.sum += Number(row.pct ?? 0);
    entry.n += 1;
    if (row.level === 'strong') entry.strong += 1;
    else if (row.level === 'average') entry.average += 1;
    else entry.weak += 1;
    topicMap.set(row.topic, entry);
  }
  const topicMastery = Array.from(topicMap.entries())
    .map(([topic, e]) => ({
      topic,
      avgPct: Number((e.sum / Math.max(e.n, 1)).toFixed(1)),
      strongCount: e.strong,
      averageCount: e.average,
      weakCount: e.weak,
      totalStudents: e.n
    }))
    .sort((a, b) => a.avgPct - b.avgPct);

  // Hardest MCQ / choose_explain questions
  const mcqIds = questionRows.filter(q => q.correct).map(q => q.id);
  const hardestQuestions: PostExamAnalytics['hardestQuestions'] = [];
  if (mcqIds.length > 0) {
    const answerRows = await db.select({
      questionId: schema.answers.questionId,
      chosen: schema.answers.chosen
    })
      .from(schema.answers)
      .innerJoin(schema.attempts, eq(schema.answers.attemptId, schema.attempts.id))
      .where(and(eq(schema.attempts.examId, examId), inArray(schema.answers.questionId, mcqIds)));

    const stats = new Map<string, { correct: number; total: number }>();
    const qLookup = new Map(questionRows.map(q => [q.id, q]));
    for (const a of answerRows) {
      const q = qLookup.get(a.questionId);
      if (!q || !q.correct) continue;
      const st = stats.get(a.questionId) || { correct: 0, total: 0 };
      st.total += 1;
      if (a.chosen && a.chosen.toLowerCase() === q.correct.toLowerCase()) {
        st.correct += 1;
      }
      stats.set(a.questionId, st);
    }

    for (const [qid, st] of stats.entries()) {
      const q = qLookup.get(qid);
      if (!q || st.total === 0) continue;
      hardestQuestions.push({
        questionId: qid,
        topic: q.topic,
        type: q.type,
        promptPreview: q.bodyMd.replace(/\s+/g, ' ').slice(0, 90),
        correctRatePct: Number(((st.correct / st.total) * 100).toFixed(1)),
        attempts: st.total
      });
    }
    hardestQuestions.sort((a, b) => a.correctRatePct - b.correctRatePct);
  }

  // Speaking review queue stats
  const speakingReviewQueue = {
    pending: 0,
    processing: 0,
    review: 0,
    final: 0,
    failed: 0,
    flaggedCount: 0
  };
  for (const sp of spokenRows) {
    if (sp.status in speakingReviewQueue) {
      (speakingReviewQueue as any)[sp.status] += 1;
    }
    const pr = sp.pointResults as any;
    if (pr && Array.isArray(pr.flags) && pr.flags.length > 0) {
      speakingReviewQueue.flaggedCount += 1;
    }
  }

  // Typing stats (safe if no typing rows exist yet)
  let typingSummary = { responses: 0, avgWpm: 0, avgAccuracyPct: 0 };
  try {
    const typingAgg = await db.execute(sql`
      SELECT
        count(*)::int AS responses,
        coalesce(avg(wpm), 0)::float AS avg_wpm,
        coalesce(avg(accuracy_pct), 0)::float AS avg_accuracy
      FROM typing_answers ta
      JOIN attempts a ON a.id = ta.attempt_id
      WHERE a.exam_id = ${examId}
    `);
    const row = (typingAgg as any)?.rows?.[0] ?? (Array.isArray(typingAgg) ? typingAgg[0] : null);
    if (row) {
      typingSummary = {
        responses: Number(row.responses || 0),
        avgWpm: Number(Number(row.avg_wpm || 0).toFixed(1)),
        avgAccuracyPct: Number(Number(row.avg_accuracy || 0).toFixed(1))
      };
    }
  } catch {
    // Table not migrated yet — ignore gracefully
  }

  return {
    examId,
    generatedAt: new Date().toISOString(),
    summary: {
      totalAttempts: attemptRows.length,
      submittedCount,
      pendingReviewCount,
      averageScore: Number(avg.toFixed(1)),
      medianScore: Number(median(scores).toFixed(1)),
      passRate: resultRows.length > 0 ? Number(((passCount / resultRows.length) * 100).toFixed(1)) : 0,
      highestScore: scores.length > 0 ? Number(Math.max(...scores).toFixed(1)) : 0,
      lowestScore: scores.length > 0 ? Number(Math.min(...scores).toFixed(1)) : 0
    },
    scoreSpread,
    topicMastery,
    hardestQuestions: hardestQuestions.slice(0, 10),
    speakingReviewQueue,
    typingSummary
  };
}
