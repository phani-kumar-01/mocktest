import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import ExcelJS from 'exceljs';
import { eq, and, sql, inArray, desc } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { invalidateExamReportCaches } from '../mail/pdf.js';
import {
  UpdateScoringSchema,
  StudentAnalysisResponse,
  ExamResultsSummary,
  ExamResultRow,
  StudentWrongQuestion,
  StudentDetailedQuestion,
  AttemptMetadata
} from '@elite/shared';

/**
 * Shared service function to compute results for a SINGLE attempt and persist:
 * - results record (score, grade, passed, raw)
 * - topicScores records (topic, subtopic, correct, total, pct, level: strong/average/weak)
 */
export async function computeAttemptResults(attemptId: string): Promise<boolean> {
  const [attempt] = await db.select().from(schema.attempts).where(eq(schema.attempts.id, attemptId)).limit(1);
  if (!attempt) return false;

  const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, attempt.examId)).limit(1);
  if (!exam) return false;

  // Pre-fetch all questions for this exam
  const poolQuestions = await db.select()
    .from(schema.examQuestions)
    .where(eq(schema.examQuestions.examId, exam.id));

  const questionMap = new Map(poolQuestions.map(p => [p.id, p]));

  // Thresholds (nullish-safe so 0 is respected for normalised 0-100% exams)
  const passTotal = exam.passTotal != null ? Number(exam.passTotal) : 40;
  const passAssignmentMin = exam.passAssignmentMin != null ? Number(exam.passAssignmentMin) : 0;
  const passExamMin = exam.passExamMin != null ? Number(exam.passExamMin) : 40;
  const strongThreshold = exam.strongThreshold != null ? Number(exam.strongThreshold) : 70;
  const weakThreshold = exam.weakThreshold != null ? Number(exam.weakThreshold) : 50;
  const assignmentMarks = exam.assignmentMarks != null ? Number(exam.assignmentMarks) : 0;
  const examMax = exam.examMax != null ? Number(exam.examMax) : 100;
  const gradeTiers = (exam.gradeTiers as any[]) || [
    { min: 90, label: 'Distinction' },
    { min: 75, label: 'First Class' },
    { min: 60, label: 'Merit' },
    { min: 40, label: 'Pass' }
  ];

  const qOrder = attempt.questionOrder as { qid: string; options: string[] }[];
  const [userAnswers, spokenRows] = await Promise.all([
    db.select().from(schema.answers).where(eq(schema.answers.attemptId, attempt.id)),
    db.select().from(schema.spokenAnswers).where(eq(schema.spokenAnswers.attemptId, attempt.id))
  ]);
  const ansMap = new Map(userAnswers.map(a => [a.questionId, a.chosen]));
  const spokenMap = new Map(spokenRows.map(s => [s.questionId, s]));

  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let rawScore = 0;
  let maxRaw = 0;
  let hasPendingReview = false;

  // Topic counters: topicKey -> { topic, subtopic, correct, total }
  const topicMap = new Map<string, { topic: string; subtopic: string; correct: number; total: number }>();

  for (const item of qOrder) {
    const q = questionMap.get(item.qid);
    if (!q) continue;

    const marks = Number(q.marks || 1);
    const negative = exam.negativeMarking ? Number(q.negative || 0) : 0;
    const qType = q.type || 'mcq';
    maxRaw += marks;

    const topicKey = `${q.topic}:::${q.subtopic || ''}`;
    if (!topicMap.has(topicKey)) {
      topicMap.set(topicKey, { topic: q.topic, subtopic: q.subtopic || '', correct: 0, total: 0 });
    }
    const tStat = topicMap.get(topicKey)!;
    tStat.total += 1;

    if (qType === 'speak') {
      const sp = spokenMap.get(q.id);
      if (sp && sp.status === 'final' && sp.finalScore != null) {
        const clamped = Math.max(0, Math.min(marks, Number(sp.finalScore)));
        rawScore += clamped;
        if (clamped >= marks * 0.5) {
          correctCount++;
          tStat.correct += 1;
        } else {
          wrongCount++;
        }
      } else {
        hasPendingReview = true;
        if (!sp) unansweredCount++;
      }
      continue;
    }

    const chosen = ansMap.get(q.id);
    if (qType === 'choose_explain') {
      const explainOn = q.explainOn ? q.explainOn.trim().toLowerCase() : null;
      const choseExplain = Boolean(chosen && explainOn && chosen.toLowerCase() === explainOn);

      if (!chosen) {
        unansweredCount++;
      } else if (choseExplain) {
        const sp = spokenMap.get(q.id);
        if (sp && sp.status === 'final' && sp.finalScore != null) {
          const clamped = Math.max(0, Math.min(marks, Number(sp.finalScore)));
          rawScore += clamped;
          if (clamped >= marks * 0.5) {
            correctCount++;
            tStat.correct += 1;
          } else {
            wrongCount++;
          }
        } else {
          hasPendingReview = true;
        }
      } else if (q.correct && chosen.toLowerCase() === q.correct.toLowerCase()) {
        correctCount++;
        rawScore += marks;
        tStat.correct += 1;
      } else {
        wrongCount++;
        rawScore -= negative;
      }
      continue;
    }

    // Standard MCQ scoring (identical to original behavior)
    if (!chosen) {
      unansweredCount++;
    } else if (q.correct && chosen.toLowerCase() === q.correct.toLowerCase()) {
      correctCount++;
      rawScore += marks;
      tStat.correct += 1;
    } else {
      wrongCount++;
      rawScore -= negative;
    }
  }

  const resultStatus: 'pending_review' | 'final' = hasPendingReview ? 'pending_review' : 'final';

  rawScore = Math.max(0, rawScore);
  const examScaled = maxRaw > 0 ? (rawScore / maxRaw) * examMax : 0;
  const total = assignmentMarks + examScaled;

  const passed = total >= passTotal && assignmentMarks >= passAssignmentMin && examScaled >= passExamMin;

  let gradeLabel = 'Not Passed';
  if (passed) {
    const sortedTiers = [...gradeTiers].sort((a, b) => b.min - a.min);
    for (const tier of sortedTiers) {
      if (total >= tier.min) {
        gradeLabel = tier.label;
        break;
      }
    }
  }

  // Atomically upsert result and replace topic scores to avoid delete+insert races
  const topicInserts = Array.from(topicMap.values()).map(t => {
    const pct = t.total > 0 ? (t.correct / t.total) * 100 : 0;
    let level: 'strong' | 'average' | 'weak' = 'average';
    if (pct >= strongThreshold) level = 'strong';
    else if (pct < weakThreshold) level = 'weak';

    return {
      attemptId: attempt.id,
      topic: t.topic,
      subtopic: t.subtopic,
      correct: t.correct,
      total: t.total,
      pct: String(pct),
      level
    };
  });

  await db.transaction(async (tx) => {
    await tx.select({ id: schema.attempts.id })
      .from(schema.attempts)
      .where(eq(schema.attempts.id, attempt.id))
      .for('update');

    await tx.insert(schema.results)
      .values({
        attemptId: attempt.id,
        examId: exam.id,
        studentId: attempt.studentId,
        correctCount,
        wrongCount,
        unansweredCount,
        rawScore: String(rawScore),
        maxRaw: String(maxRaw),
        examScaled: String(examScaled),
        assignmentMarks: String(assignmentMarks),
        total: String(total),
        passed,
        gradeLabel,
        status: resultStatus,
        computedAt: new Date()
      })
      .onConflictDoUpdate({
        target: schema.results.attemptId,
        set: {
          correctCount,
          wrongCount,
          unansweredCount,
          rawScore: String(rawScore),
          maxRaw: String(maxRaw),
          examScaled: String(examScaled),
          assignmentMarks: String(assignmentMarks),
          total: String(total),
          passed,
          gradeLabel,
          status: resultStatus,
          computedAt: new Date()
        }
      });

    await tx.delete(schema.topicScores).where(eq(schema.topicScores.attemptId, attempt.id));

    if (topicInserts.length > 0) {
      await tx.insert(schema.topicScores).values(topicInserts);
    }
  });

  return true;
}

/**
 * Shared service function to compute results for all submitted attempts in an exam
 */
export async function computeExamResults(examId: string): Promise<{ computedCount: number }> {
  const attempts = await db.select({ id: schema.attempts.id })
    .from(schema.attempts)
    .where(and(
      eq(schema.attempts.examId, examId),
      inArray(schema.attempts.status, ['submitted', 'auto_submitted'])
    ));

  if (attempts.length === 0) {
    return { computedCount: 0 };
  }

  for (const attempt of attempts) {
    await computeAttemptResults(attempt.id);
  }

  return { computedCount: attempts.length };
}

/**
 * Shared service function to retrieve detailed student analysis (used by admin results & PDF generator)
 */
export async function getStudentAnalysis(examId: string, studentId: string): Promise<StudentAnalysisResponse> {
  const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, examId)).limit(1);
  if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

  const [student] = await db.select().from(schema.students).where(eq(schema.students.id, studentId)).limit(1);
  if (!student) throw new AppError(404, 'NOT_FOUND', 'Student not found');

  const [attempt] = await db.select().from(schema.attempts)
    .where(and(eq(schema.attempts.examId, examId), eq(schema.attempts.studentId, studentId)))
    .limit(1);

  if (!attempt) throw new AppError(404, 'NOT_FOUND', 'No attempt found for this student');

  let [result] = await db.select().from(schema.results).where(eq(schema.results.attemptId, attempt.id)).limit(1);
  if (!result) {
    await computeAttemptResults(attempt.id);
    [result] = await db.select().from(schema.results).where(eq(schema.results.attemptId, attempt.id)).limit(1);
  }

  // Topic scores
  const tScores = await db.select().from(schema.topicScores).where(eq(schema.topicScores.attemptId, attempt.id));
  const topicScores = tScores.map(t => ({
    topic: t.topic,
    subtopic: t.subtopic || '',
    correct: t.correct || 0,
    total: t.total || 0,
    pct: Number(t.pct || 0),
    level: t.level as any,
    fewQuestions: (t.total || 0) < 2
  }));

  // Topics Good At (Strong: >= strongThreshold)
  const goodAtTopics = topicScores
    .filter(t => t.level === 'strong')
    .sort((a, b) => b.pct - a.pct)
    .map(t => ({
      topic: t.topic,
      subtopic: t.subtopic || undefined,
      pct: t.pct,
      correct: t.correct,
      total: t.total
    }));

  // Topics Left to Learn (Weak or Average: < strongThreshold, sorted weakest first)
  const leftToLearnTopics = topicScores
    .filter(t => t.level === 'weak' || t.level === 'average')
    .sort((a, b) => a.pct - b.pct)
    .map(t => ({
      topic: t.topic,
      subtopic: t.subtopic || undefined,
      pct: t.pct,
      correct: t.correct,
      total: t.total,
      recommendation: `Needs practice in ${t.topic}${t.subtopic ? ` (${t.subtopic})` : ''} - scored ${t.pct.toFixed(0)}%`
    }));

  // Focus areas sorted: weak first (lowest pct first), then average
  const focusAreas = [...topicScores]
    .filter(t => t.level === 'weak' || t.level === 'average')
    .sort((a, b) => a.pct - b.pct)
    .map(t => ({
      topic: t.topic,
      subtopic: t.subtopic,
      level: t.level,
      pct: t.pct,
      recommendation: `Revise ${t.topic}${t.subtopic ? ` → ${t.subtopic}` : ''}`
    }));

  // Load MCQ, speaking, and typing answers so PDF reports and student drilldowns never mark answered non-MCQ questions as unanswered
  const qOrder = attempt.questionOrder as { qid: string; options: string[] }[];
  const [userAnswers, spokenRows, typingRows] = await Promise.all([
    db.select().from(schema.answers).where(eq(schema.answers.attemptId, attempt.id)),
    db.select().from(schema.spokenAnswers).where(eq(schema.spokenAnswers.attemptId, attempt.id)),
    db.select().from(schema.typingAnswers).where(eq(schema.typingAnswers.attemptId, attempt.id)).catch(() => [])
  ]);
  const ansMap = new Map(userAnswers.map(a => [a.questionId, a.chosen]));
  const spokenMap = new Map(spokenRows.map(s => [s.questionId, s]));
  const typingMap = new Map(typingRows.map(t => [t.questionId, t]));

  const qIds = qOrder.map(q => q.qid);
  const questions = qIds.length > 0
    ? await db.select().from(schema.examQuestions).where(inArray(schema.examQuestions.id, qIds))
    : [];
  const qMap = new Map(questions.map(q => [q.id, q]));

  const wrongQuestions: StudentWrongQuestion[] = [];
  const allQuestions: StudentDetailedQuestion[] = [];
  let pendingReviewCount = 0;

  for (let idx = 0; idx < qOrder.length; idx++) {
    const item = qOrder[idx];
    const q = qMap.get(item.qid);
    if (!q) continue;

    const qType = q.type || 'mcq';
    const marks = Number(q.marks || 1);
    const chosen = ansMap.get(q.id) || null;
    const sp = spokenMap.get(q.id);
    const tp = typingMap.get(q.id);

    let studentAnswerValue: string | null = chosen;
    let isCorrect = false;
    let marksAwarded = 0;
    let speakingTranscript: string | null = null;
    let speakingNote: string | null = null;
    let speakingStatus: string | null = null;
    let typingWpm: number | null = null;
    let typingAccuracyPct: number | null = null;
    let typingBackspaceCount: number | null = null;

    if (qType === 'speak') {
      if (sp) {
        speakingTranscript = sp.transcript?.trim() || null;
        speakingNote = sp.teacherNote?.trim() || null;
        speakingStatus = sp.status || null;
        studentAnswerValue = speakingTranscript
          ? speakingTranscript
          : (sp.audioKey ? '[Audio recorded]' : '[Spoken response submitted]');
        if (sp.status === 'final' && sp.finalScore != null) {
          marksAwarded = Math.max(0, Math.min(marks, Number(sp.finalScore)));
          isCorrect = marks > 0 ? marksAwarded >= marks * 0.5 : marksAwarded > 0;
        } else {
          pendingReviewCount++;
          marksAwarded = sp.suggestedScore != null ? Number(sp.suggestedScore) : 0;
          isCorrect = false;
        }
      } else {
        studentAnswerValue = null;
      }
    } else if (qType === 'typing') {
      if (tp) {
        typingWpm = Number(tp.wpm || 0);
        typingAccuracyPct = Number(tp.accuracyPct || 0);
        typingBackspaceCount = Number(tp.backspaceCount || 0);
        studentAnswerValue = tp.typedText;
        marksAwarded = Number(((typingAccuracyPct / 100) * marks).toFixed(2));
        isCorrect = typingAccuracyPct >= 50;
      } else {
        studentAnswerValue = null;
      }
    } else if (qType === 'choose_explain') {
      const explainOn = q.explainOn ? q.explainOn.trim().toLowerCase() : null;
      const choseExplain = Boolean(chosen && explainOn && chosen.toLowerCase() === explainOn);
      if (sp) {
        speakingTranscript = sp.transcript?.trim() || null;
        speakingNote = sp.teacherNote?.trim() || null;
        speakingStatus = sp.status || null;
      }
      if (choseExplain) {
        if (sp && sp.status === 'final' && sp.finalScore != null) {
          marksAwarded = Math.max(0, Math.min(marks, Number(sp.finalScore)));
          isCorrect = marks > 0 ? marksAwarded >= marks * 0.5 : marksAwarded > 0;
        } else {
          pendingReviewCount++;
          marksAwarded = sp?.suggestedScore != null ? Number(sp.suggestedScore) : 0;
          isCorrect = false;
        }
      } else {
        isCorrect = chosen && q.correct ? chosen.toLowerCase() === q.correct.toLowerCase() : false;
        const negative = exam.negativeMarking ? Number(q.negative || 0) : 0;
        marksAwarded = isCorrect ? marks : (chosen ? -negative : 0);
      }
      studentAnswerValue = chosen;
    } else {
      isCorrect = chosen && q.correct ? chosen.toLowerCase() === q.correct.toLowerCase() : false;
      const negative = exam.negativeMarking ? Number(q.negative || 0) : 0;
      marksAwarded = isCorrect ? marks : (chosen ? -negative : 0);
    }

    const expectedAnswer = q.correct || (qType === 'speak' ? 'Teacher rubric / key points' : qType === 'typing' ? 'Exact passage match' : '');

    if (!isCorrect) {
      wrongQuestions.push({
        questionId: q.id,
        topic: q.topic,
        subtopic: q.subtopic || undefined,
        bodyMd: q.bodyMd,
        codeSnippet: q.codeSnippet,
        codeLang: q.codeLang,
        studentAnswer: qType === 'choose_explain' && speakingTranscript
          ? `${studentAnswerValue ?? ''} — ${speakingTranscript}`.trim()
          : studentAnswerValue,
        correctAnswer: expectedAnswer,
        explanationMd: q.explanationMd
      });
    }

    const options = item.options.map(optKey => {
      let text = '';
      if (optKey === 'a') text = q.optionA || '';
      if (optKey === 'b') text = q.optionB || '';
      if (optKey === 'c') text = q.optionC || '';
      if (optKey === 'd') text = q.optionD || '';
      return { key: optKey, text };
    });

    allQuestions.push({
      questionId: q.id,
      index: idx + 1,
      type: qType,
      topic: q.topic,
      subtopic: q.subtopic || undefined,
      bodyMd: q.bodyMd,
      codeSnippet: q.codeSnippet,
      codeLang: q.codeLang,
      options,
      studentAnswer: studentAnswerValue,
      correctAnswer: expectedAnswer,
      isCorrect,
      marksAwarded,
      maxMarks: marks,
      explanationMd: q.explanationMd,
      speakingTranscript,
      speakingNote,
      speakingStatus,
      typingWpm,
      typingAccuracyPct,
      typingBackspaceCount
    });
  }

  const attemptMeta: AttemptMetadata = {
    attemptId: attempt.id,
    startedAt: attempt.startedAt.toISOString(),
    submittedAt: attempt.submittedAt ? attempt.submittedAt.toISOString() : null,
    status: attempt.status,
    tabSwitches: attempt.tabSwitches || 0,
    securityViolations: attempt.securityViolations || 0,
    isSafeBrowser: attempt.isSafeBrowser !== false
  };

  const correctCount = result?.correctCount ?? allQuestions.filter(q => q.isCorrect).length;
  const wrongCount = result?.wrongCount ?? allQuestions.filter(q => q.studentAnswer && !q.isCorrect).length;
  const unansweredCount = result?.unansweredCount ?? allQuestions.filter(q => !q.studentAnswer).length;
  const totalQuestions = allQuestions.length || (correctCount + wrongCount + unansweredCount);
  const attemptedCount = correctCount + wrongCount;

  return {
    examId: exam.id,
    examTitle: exam.title,
    studentId: student.id,
    rollNo: student.rollNo,
    studentName: student.name,
    totalQuestions,
    attemptedCount,
    unansweredCount,
    correctCount,
    wrongCount,
    assignmentMarks: result?.assignmentMarks != null ? Number(result.assignmentMarks) : 0,
    assignmentMax: exam.assignmentMax != null ? Number(exam.assignmentMax) : 0,
    examScaled: result?.examScaled != null ? Number(result.examScaled) : 0,
    examMax: exam.examMax != null ? Number(exam.examMax) : 100,
    total: Number(result?.total || 0),
    passed: Boolean(result?.passed),
    gradeLabel: result?.gradeLabel || 'Not Passed',
    goodAtTopics,
    leftToLearnTopics,
    topicScores,
    focusAreas,
    wrongQuestions,
    allQuestions,
    attemptMeta,
    resultStatus: (result?.status as 'pending_review' | 'final') || (pendingReviewCount > 0 ? 'pending_review' : 'final'),
    computedAt: result?.computedAt ? result.computedAt.toISOString() : null,
    isFinalized: (result?.status || (pendingReviewCount > 0 ? 'pending_review' : 'final')) === 'final',
    pendingReviewCount
  };
}

const resultsRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requireRole('admin'));

  // 1. POST /api/admin/exams/:id/compute
  fastify.post('/admin/exams/:id/compute', async (request, reply) => {
    const { id } = request.params as { id: string };
    const res = await computeExamResults(id);
    invalidateExamReportCaches(id).catch(() => {});
    return reply.send(res);
  });

  // 2. GET /api/admin/exams/:id/results (with Good At & Left to Learn Topic Analytics)
  fastify.get('/admin/exams/:id/results', async (request, reply) => {
    const { id } = request.params as { id: string };

    const getRows = () => db.select({
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      correctCount: schema.results.correctCount,
      wrongCount: schema.results.wrongCount,
      unansweredCount: schema.results.unansweredCount,
      rawScore: schema.results.rawScore,
      maxRaw: schema.results.maxRaw,
      examScaled: schema.results.examScaled,
      assignmentMarks: schema.results.assignmentMarks,
      total: schema.results.total,
      passed: schema.results.passed,
      gradeLabel: schema.results.gradeLabel
    })
      .from(schema.results)
      .innerJoin(schema.students, eq(schema.results.studentId, schema.students.id))
      .where(eq(schema.results.examId, id))
      .orderBy(desc(schema.results.total));

    let rows = await getRows();

    // If no results computed yet but submitted attempts exist, compute now
    if (rows.length === 0) {
      const submittedAttempts = await db.select({ id: schema.attempts.id })
        .from(schema.attempts)
        .where(and(eq(schema.attempts.examId, id), inArray(schema.attempts.status, ['submitted', 'auto_submitted'])));

      if (submittedAttempts.length > 0) {
        await computeExamResults(id);
        rows = await getRows();
      }
    }

    // Fetch topic scores for all students in this exam
    const tScores = await db.select({
      studentId: schema.attempts.studentId,
      topic: schema.topicScores.topic,
      pct: schema.topicScores.pct,
      level: schema.topicScores.level
    })
      .from(schema.topicScores)
      .innerJoin(schema.attempts, eq(schema.topicScores.attemptId, schema.attempts.id))
      .where(eq(schema.attempts.examId, id));

    const studentTopicMap = new Map<string, { goodAt: Set<string>; leftToLearn: Set<string>; scores: { topic: string; pct: number; level: any }[] }>();
    for (const ts of tScores) {
      if (!studentTopicMap.has(ts.studentId)) {
        studentTopicMap.set(ts.studentId, { goodAt: new Set(), leftToLearn: new Set(), scores: [] });
      }
      const item = studentTopicMap.get(ts.studentId)!;
      const pctNum = Number(ts.pct || 0);
      item.scores.push({ topic: ts.topic, pct: pctNum, level: ts.level as any });
      if (ts.level === 'strong') {
        item.goodAt.add(ts.topic);
      } else if (ts.level === 'weak' || ts.level === 'average') {
        item.leftToLearn.add(ts.topic);
      }
    }

    const totalAttempts = rows.length;
    let passedCount = 0;
    const totals: number[] = [];

    const formattedRows: ExamResultRow[] = rows.map(r => {
      const tot = Number(r.total || 0);
      totals.push(tot);
      if (r.passed) passedCount++;

      const tData = studentTopicMap.get(r.studentId);

      return {
        studentId: r.studentId,
        rollNo: r.rollNo,
        name: r.name,
        correctCount: r.correctCount || 0,
        wrongCount: r.wrongCount || 0,
        unansweredCount: r.unansweredCount || 0,
        rawScore: Number(r.rawScore || 0),
        maxRaw: Number(r.maxRaw || 0),
        examScaled: Number(r.examScaled || 0),
        assignmentMarks: Number(r.assignmentMarks || 0),
        total: tot,
        passed: Boolean(r.passed),
        gradeLabel: r.gradeLabel || 'Not Passed',
        goodAtTopics: tData ? Array.from(tData.goodAt).sort() : [],
        leftToLearnTopics: tData ? Array.from(tData.leftToLearn).sort() : [],
        topicScores: tData?.scores || []
      };
    });

    totals.sort((a, b) => a - b);
    const sum = totals.reduce((acc, v) => acc + v, 0);
    const avg = totalAttempts > 0 ? sum / totalAttempts : 0;
    const mid = Math.floor(totalAttempts / 2);
    const median = totalAttempts === 0
      ? 0
      : totalAttempts % 2 !== 0
      ? totals[mid]
      : (totals[mid - 1] + totals[mid]) / 2;

    // 5-bucket score distribution (aligned with analytics.ts)
    const bins = ['0-19', '20-39', '40-59', '60-79', '80-100'];
    const binCounts: Record<string, number> = { '0-19': 0, '20-39': 0, '40-59': 0, '60-79': 0, '80-100': 0 };

    for (const score of totals) {
      if (score < 20) binCounts['0-19']++;
      else if (score < 40) binCounts['20-39']++;
      else if (score < 60) binCounts['40-59']++;
      else if (score < 80) binCounts['60-79']++;
      else binCounts['80-100']++;
    }

    const summary: ExamResultsSummary = {
      totalAttempts,
      passedCount,
      passRate: totalAttempts > 0 ? Math.round((passedCount / totalAttempts) * 100 * 10) / 10 : 0,
      avgTotal: Math.round(avg * 100) / 100,
      medianTotal: Math.round(median * 100) / 100,
      highestTotal: totals.length > 0 ? totals[totals.length - 1] : 0,
      lowestTotal: totals.length > 0 ? totals[0] : 0,
      distribution: bins.map(b => ({ bin: b, count: binCounts[b] }))
    };

    return reply.send({ rows: formattedRows, summary });
  });

  // 3. GET /api/admin/exams/:id/topic-matrix
  fastify.get('/admin/exams/:id/topic-matrix', async (request, reply) => {
    const { id } = request.params as { id: string };

    const tScores = await db.select({
      studentId: schema.attempts.studentId,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      topic: schema.topicScores.topic,
      pct: schema.topicScores.pct,
      level: schema.topicScores.level
    })
      .from(schema.topicScores)
      .innerJoin(schema.attempts, eq(schema.topicScores.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .where(eq(schema.attempts.examId, id));

    const topicSet = new Set<string>();
    const studentMap = new Map<string, { studentId: string; rollNo: string; name: string; scores: Record<string, { pct: number; level: string }> }>();
    const topicSums = new Map<string, { totalPct: number; count: number }>();

    for (const row of tScores) {
      topicSet.add(row.topic);

      if (!studentMap.has(row.studentId)) {
        studentMap.set(row.studentId, {
          studentId: row.studentId,
          rollNo: row.rollNo,
          name: row.name,
          scores: {}
        });
      }

      const pctNum = Number(row.pct || 0);
      studentMap.get(row.studentId)!.scores[row.topic] = {
        pct: pctNum,
        level: row.level || 'average'
      };

      if (!topicSums.has(row.topic)) {
        topicSums.set(row.topic, { totalPct: 0, count: 0 });
      }
      const sum = topicSums.get(row.topic)!;
      sum.totalPct += pctNum;
      sum.count += 1;
    }

    const topics = Array.from(topicSet).sort();
    const classWeak = Array.from(topicSums.entries()).map(([topic, data]) => ({
      topic,
      avgPct: Math.round((data.totalPct / data.count) * 10) / 10
    })).sort((a, b) => a.avgPct - b.avgPct);

    return reply.send({
      topics,
      rows: Array.from(studentMap.values()),
      classWeak
    });
  });

  // 4. GET /api/admin/exams/:id/students/:studentId/analysis
  fastify.get('/admin/exams/:id/students/:studentId/analysis', async (request, reply) => {
    const { id, studentId } = request.params as { id: string; studentId: string };
    const analysis = await getStudentAnalysis(id, studentId);
    return reply.send(analysis);
  });

  // 5. GET /api/admin/exams/:id/export.xlsx (Full Multi-Sheet Export)
  fastify.get('/admin/exams/:id/export.xlsx', async (request, reply) => {
    const { id } = request.params as { id: string };
    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    // Compute only missing finalized results so exporting stays instant and skips in_progress attempts
    const missingAttempts = await db.select({ id: schema.attempts.id })
      .from(schema.attempts)
      .leftJoin(schema.results, eq(schema.attempts.id, schema.results.attemptId))
      .where(and(
        eq(schema.attempts.examId, id),
        inArray(schema.attempts.status, ['submitted', 'auto_submitted']),
        sql`${schema.results.attemptId} is null`
      ));
    for (const a of missingAttempts) {
      await computeAttemptResults(a.id);
    }

    // Neutralize Excel/CSV formula injection (CWE-1236)
    const safeCell = (val: unknown): string => {
      const s = String(val ?? '');
      return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    };

    const assignmentMax = exam.assignmentMax != null ? Number(exam.assignmentMax) : 0;
    const examMax = exam.examMax != null ? Number(exam.examMax) : 100;
    const strongThreshold = exam.strongThreshold != null ? Number(exam.strongThreshold) : 70;
    const weakThreshold = exam.weakThreshold != null ? Number(exam.weakThreshold) : 50;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Elite Mock Test';
    workbook.created = new Date();

    // Sheet 1: Results with Good At & Left to Learn
    const resSheet = workbook.addWorksheet('Results');
    const resColumns: any[] = [
      { header: 'Roll No', key: 'rollNo', width: 15 },
      { header: 'Student Name', key: 'name', width: 25 },
      { header: 'Correct', key: 'correct', width: 10 },
      { header: 'Wrong', key: 'wrong', width: 10 },
      { header: 'Unanswered', key: 'unanswered', width: 12 },
      { header: 'Raw Score', key: 'raw', width: 12 },
      { header: `Normalised Score (${examMax})`, key: 'examScaled', width: 22 }
    ];
    if (assignmentMax > 0) {
      resColumns.push({ header: `Assignment (${assignmentMax})`, key: 'assignment', width: 18 });
    }
    resColumns.push(
      { header: 'Total (100)', key: 'total', width: 14 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Grade', key: 'grade', width: 20 },
      { header: 'Topics Good At', key: 'goodAt', width: 35 },
      { header: 'Topics Left to Learn', key: 'leftToLearn', width: 35 }
    );
    resSheet.columns = resColumns;
    resSheet.getRow(1).font = { bold: true };

    const resultsRows = await db.select({
      attemptId: schema.results.attemptId,
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      correct: schema.results.correctCount,
      wrong: schema.results.wrongCount,
      unanswered: schema.results.unansweredCount,
      raw: schema.results.rawScore,
      examScaled: schema.results.examScaled,
      assignment: schema.results.assignmentMarks,
      total: schema.results.total,
      passed: schema.results.passed,
      grade: schema.results.gradeLabel
    })
      .from(schema.results)
      .innerJoin(schema.students, eq(schema.results.studentId, schema.students.id))
      .where(eq(schema.results.examId, id))
      .orderBy(desc(schema.results.total));

    const allTopicScores = await db.select({
      studentId: schema.attempts.studentId,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      topic: schema.topicScores.topic,
      subtopic: schema.topicScores.subtopic,
      correct: schema.topicScores.correct,
      total: schema.topicScores.total,
      pct: schema.topicScores.pct,
      level: schema.topicScores.level
    })
      .from(schema.topicScores)
      .innerJoin(schema.attempts, eq(schema.topicScores.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .where(eq(schema.attempts.examId, id));

    const topicSummaryMap = new Map<string, { good: string[]; left: string[]; all: Record<string, number> }>();
    const allTopicsSet = new Set<string>();
    const classTopicStats = new Map<string, { attempts: number; correct: number; total: number }>();

    for (const ts of allTopicScores) {
      allTopicsSet.add(ts.topic);
      if (!topicSummaryMap.has(ts.studentId)) {
        topicSummaryMap.set(ts.studentId, { good: [], left: [], all: {} });
      }
      const entry = topicSummaryMap.get(ts.studentId)!;
      const pctVal = Number(ts.pct || 0);
      entry.all[ts.topic] = pctVal;
      if (ts.level === 'strong') {
        entry.good.push(`${ts.topic} (${pctVal.toFixed(0)}%)`);
      } else if (ts.level === 'weak' || ts.level === 'average') {
        entry.left.push(`${ts.topic} (${pctVal.toFixed(0)}%)`);
      }

      if (!classTopicStats.has(ts.topic)) {
        classTopicStats.set(ts.topic, { attempts: 0, correct: 0, total: 0 });
      }
      const ct = classTopicStats.get(ts.topic)!;
      ct.attempts += 1;
      ct.correct += Number(ts.correct || 0);
      ct.total += Number(ts.total || 0);
    }

    for (const r of resultsRows) {
      const tInfo = topicSummaryMap.get(r.studentId);
      const rowObj: Record<string, any> = {
        rollNo: safeCell(r.rollNo),
        name: safeCell(r.name),
        correct: r.correct,
        wrong: r.wrong,
        unanswered: r.unanswered,
        raw: Number(r.raw || 0).toFixed(2),
        examScaled: Number(r.examScaled || 0).toFixed(2),
        total: Number(r.total || 0).toFixed(2),
        status: r.passed ? 'PASSED' : 'FAILED',
        grade: safeCell(r.grade),
        goodAt: safeCell(tInfo?.good?.join(', ') || 'None'),
        leftToLearn: safeCell(tInfo?.left?.join(', ') || 'None')
      };
      if (assignmentMax > 0) {
        rowObj.assignment = Number(r.assignment || 0).toFixed(2);
      }
      resSheet.addRow(rowObj);
    }

    // Sheet 2: Topic Matrix (Student x Topic %)
    const matrixSheet = workbook.addWorksheet('Topic Matrix');
    const sortedTopics = Array.from(allTopicsSet).sort();
    matrixSheet.columns = [
      { header: 'Roll No', key: 'rollNo', width: 15 },
      { header: 'Student Name', key: 'name', width: 25 },
      ...sortedTopics.map(t => ({ header: `${t} (%)`, key: t, width: 18 }))
    ];
    matrixSheet.getRow(1).font = { bold: true };

    for (const r of resultsRows) {
      const tInfo = topicSummaryMap.get(r.studentId);
      const rowData: Record<string, any> = {
        rollNo: safeCell(r.rollNo),
        name: safeCell(r.name)
      };
      for (const t of sortedTopics) {
        rowData[t] = tInfo?.all[t] !== undefined ? `${tInfo.all[t].toFixed(0)}%` : '—';
      }
      matrixSheet.addRow(rowData);
    }

    // Sheet 3: Class Weak Topics (sorted weakest first)
    const weakSheet = workbook.addWorksheet('Class Weak Topics');
    weakSheet.columns = [
      { header: 'Topic', key: 'topic', width: 30 },
      { header: 'Student Rows', key: 'attempts', width: 15 },
      { header: 'Total Correct', key: 'correct', width: 15 },
      { header: 'Total Questions', key: 'total', width: 16 },
      { header: 'Class Avg (%)', key: 'avgPct', width: 15 },
      { header: 'Level', key: 'level', width: 14 }
    ];
    weakSheet.getRow(1).font = { bold: true };

    const classWeakRows = Array.from(classTopicStats.entries())
      .map(([topic, stat]) => {
        const avgPct = stat.total > 0 ? (stat.correct / stat.total) * 100 : 0;
        const level = avgPct >= strongThreshold ? 'STRONG' : avgPct >= weakThreshold ? 'AVERAGE' : 'WEAK';
        return { topic, attempts: stat.attempts, correct: stat.correct, total: stat.total, avgPct: Number(avgPct.toFixed(1)), level };
      })
      .sort((a, b) => a.avgPct - b.avgPct);

    for (const row of classWeakRows) {
      weakSheet.addRow({ ...row, topic: safeCell(row.topic) });
    }

    // Sheet 4: Student Topic Details (long format for filtering/pivot tables)
    const detailSheet = workbook.addWorksheet('Student Topic Details');
    detailSheet.columns = [
      { header: 'Roll No', key: 'rollNo', width: 15 },
      { header: 'Student Name', key: 'name', width: 25 },
      { header: 'Topic', key: 'topic', width: 28 },
      { header: 'Subtopic', key: 'subtopic', width: 22 },
      { header: 'Correct', key: 'correct', width: 10 },
      { header: 'Total', key: 'total', width: 10 },
      { header: 'Percentage (%)', key: 'pct', width: 15 },
      { header: 'Level', key: 'level', width: 14 }
    ];
    detailSheet.getRow(1).font = { bold: true };

    const sortedDetails = [...allTopicScores].sort((a, b) => a.rollNo.localeCompare(b.rollNo) || a.topic.localeCompare(b.topic));
    for (const ts of sortedDetails) {
      detailSheet.addRow({
        rollNo: safeCell(ts.rollNo),
        name: safeCell(ts.name),
        topic: safeCell(ts.topic),
        subtopic: safeCell(ts.subtopic || '—'),
        correct: ts.correct,
        total: ts.total,
        pct: Number(ts.pct || 0).toFixed(1),
        level: String(ts.level || '').toUpperCase()
      });
    }

    // Sheet 5: Attempts Summary (audit, timing, violations)
    const attemptsSheet = workbook.addWorksheet('Attempts Summary');
    attemptsSheet.columns = [
      { header: 'Roll No', key: 'rollNo', width: 15 },
      { header: 'Student Name', key: 'name', width: 25 },
      { header: 'Attempt Status', key: 'status', width: 16 },
      { header: 'Started At', key: 'startedAt', width: 22 },
      { header: 'Submitted At', key: 'submittedAt', width: 22 },
      { header: 'Tab Switches', key: 'tabSwitches', width: 14 },
      { header: 'Security Violations', key: 'securityViolations', width: 18 },
      { header: 'Correct', key: 'correct', width: 10 },
      { header: 'Wrong', key: 'wrong', width: 10 },
      { header: 'Unanswered', key: 'unanswered', width: 12 },
      { header: 'Raw Score', key: 'raw', width: 12 },
      { header: 'Total (100)', key: 'total', width: 14 }
    ];
    attemptsSheet.getRow(1).font = { bold: true };

    const attemptRows = await db.select({
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      status: schema.attempts.status,
      startedAt: schema.attempts.startedAt,
      submittedAt: schema.attempts.submittedAt,
      tabSwitches: schema.attempts.tabSwitches,
      securityViolations: schema.attempts.securityViolations,
      correct: schema.results.correctCount,
      wrong: schema.results.wrongCount,
      unanswered: schema.results.unansweredCount,
      raw: schema.results.rawScore,
      total: schema.results.total
    })
      .from(schema.attempts)
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .leftJoin(schema.results, eq(schema.attempts.id, schema.results.attemptId))
      .where(eq(schema.attempts.examId, id))
      .orderBy(schema.students.rollNo);

    for (const a of attemptRows) {
      attemptsSheet.addRow({
        rollNo: safeCell(a.rollNo),
        name: safeCell(a.name),
        status: a.status,
        startedAt: a.startedAt ? new Date(a.startedAt).toLocaleString() : '—',
        submittedAt: a.submittedAt ? new Date(a.submittedAt).toLocaleString() : '—',
        tabSwitches: a.tabSwitches ?? 0,
        securityViolations: a.securityViolations ?? 0,
        correct: a.correct ?? 0,
        wrong: a.wrong ?? 0,
        unanswered: a.unanswered ?? 0,
        raw: a.raw != null ? Number(a.raw).toFixed(2) : '—',
        total: a.total != null ? Number(a.total).toFixed(2) : '—'
      });
    }

    // Sheet 6: Speaking Responses (full transcripts, flags, scores, teacher notes)
    const speakingExportRows = await db.select({
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      topic: schema.examQuestions.topic,
      type: schema.examQuestions.type,
      questionBody: schema.examQuestions.bodyMd,
      maxMarks: schema.examQuestions.marks,
      originalTranscript: schema.spokenAnswers.originalTranscript,
      editedTranscript: schema.spokenAnswers.editedTranscript,
      transcript: schema.spokenAnswers.transcript,
      suggestedScore: schema.spokenAnswers.suggestedScore,
      finalScore: schema.spokenAnswers.finalScore,
      status: schema.spokenAnswers.status,
      pointResults: schema.spokenAnswers.pointResults,
      reviewedBy: schema.spokenAnswers.reviewedBy,
      reviewedAt: schema.spokenAnswers.reviewedAt,
      teacherNote: schema.spokenAnswers.teacherNote,
      audioKey: schema.spokenAnswers.audioKey,
      durationMs: schema.spokenAnswers.durationMs
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .innerJoin(schema.examQuestions, eq(schema.spokenAnswers.questionId, schema.examQuestions.id))
      .where(eq(schema.attempts.examId, id))
      .orderBy(schema.students.rollNo);

    if (speakingExportRows.length > 0) {
      const spSheet = workbook.addWorksheet('Speaking Responses');
      spSheet.columns = [
        { header: 'Roll No', key: 'rollNo', width: 15 },
        { header: 'Student Name', key: 'name', width: 22 },
        { header: 'Topic', key: 'topic', width: 16 },
        { header: 'Type', key: 'type', width: 15 },
        { header: 'Question', key: 'question', width: 40 },
        { header: 'Original STT', key: 'original', width: 40 },
        { header: 'Edited Transcript', key: 'edited', width: 40 },
        { header: 'Final Transcript', key: 'transcript', width: 40 },
        { header: 'Duration (s)', key: 'durationSec', width: 12 },
        { header: 'Suggested Score', key: 'suggested', width: 15 },
        { header: 'Final Score', key: 'final', width: 12 },
        { header: 'Max Marks', key: 'maxMarks', width: 11 },
        { header: 'Status', key: 'status', width: 12 },
        { header: 'Flags', key: 'flags', width: 28 },
        { header: 'Reviewed By', key: 'reviewedBy', width: 16 },
        { header: 'Reviewed At', key: 'reviewedAt', width: 20 },
        { header: 'Teacher Note', key: 'note', width: 32 },
        { header: 'Has Audio', key: 'hasAudio', width: 11 }
      ];
      spSheet.getRow(1).font = { bold: true };
      for (const s of speakingExportRows) {
        const flags = Array.isArray((s.pointResults as any)?.flags) ? (s.pointResults as any).flags.join('; ') : '';
        spSheet.addRow({
          rollNo: safeCell(s.rollNo),
          name: safeCell(s.name),
          topic: safeCell(s.topic),
          type: s.type,
          question: safeCell(s.questionBody),
          original: safeCell(s.originalTranscript ?? ''),
          edited: safeCell(s.editedTranscript ?? ''),
          transcript: safeCell(s.transcript ?? ''),
          durationSec: s.durationMs != null ? Number((s.durationMs / 1000).toFixed(1)) : '—',
          suggested: s.suggestedScore != null ? Number(s.suggestedScore).toFixed(2) : '—',
          final: s.finalScore != null ? Number(s.finalScore).toFixed(2) : '—',
          maxMarks: Number(s.maxMarks || 1),
          status: s.status,
          flags: safeCell(flags),
          reviewedBy: safeCell(s.reviewedBy ?? ''),
          reviewedAt: s.reviewedAt ? new Date(s.reviewedAt).toLocaleString() : '—',
          note: safeCell(s.teacherNote ?? ''),
          hasAudio: s.audioKey ? 'YES' : 'NO'
        });
      }
    }

    // Sheet 7: Typing Responses (WPM, accuracy, backspaces, mistakes)
    const typingExportRows = await db.select({
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      topic: schema.examQuestions.topic,
      reference: schema.examQuestions.codeSnippet,
      prompt: schema.examQuestions.bodyMd,
      typedText: schema.typingAnswers.typedText,
      wpm: schema.typingAnswers.wpm,
      accuracyPct: schema.typingAnswers.accuracyPct,
      backspaceCount: schema.typingAnswers.backspaceCount,
      durationMs: schema.typingAnswers.durationMs,
      mistakes: schema.typingAnswers.mistakes
    })
      .from(schema.typingAnswers)
      .innerJoin(schema.attempts, eq(schema.typingAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .innerJoin(schema.examQuestions, eq(schema.typingAnswers.questionId, schema.examQuestions.id))
      .where(eq(schema.attempts.examId, id))
      .orderBy(schema.students.rollNo)
      .catch(() => []);

    if (typingExportRows.length > 0) {
      const tySheet = workbook.addWorksheet('Typing Responses');
      tySheet.columns = [
        { header: 'Roll No', key: 'rollNo', width: 15 },
        { header: 'Student Name', key: 'name', width: 22 },
        { header: 'Topic', key: 'topic', width: 16 },
        { header: 'Reference Passage', key: 'reference', width: 45 },
        { header: 'Typed Text', key: 'typedText', width: 45 },
        { header: 'WPM', key: 'wpm', width: 10 },
        { header: 'Accuracy (%)', key: 'accuracy', width: 14 },
        { header: 'Backspaces', key: 'backspaces', width: 12 },
        { header: 'Duration (s)', key: 'durationSec', width: 12 },
        { header: 'Mistake Count', key: 'mistakeCount', width: 14 }
      ];
      tySheet.getRow(1).font = { bold: true };
      for (const t of typingExportRows) {
        const mistakeList = Array.isArray(t.mistakes) ? t.mistakes : [];
        tySheet.addRow({
          rollNo: safeCell(t.rollNo),
          name: safeCell(t.name),
          topic: safeCell(t.topic),
          reference: safeCell(t.reference || t.prompt),
          typedText: safeCell(t.typedText),
          wpm: Number(t.wpm || 0).toFixed(1),
          accuracy: Number(t.accuracyPct || 0).toFixed(1),
          backspaces: t.backspaceCount ?? 0,
          durationSec: Number(((t.durationMs || 0) / 1000).toFixed(1)),
          mistakeCount: mistakeList.length
        });
      }
    }

    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename="Elite_Results_${exam.title.replace(/\s+/g, '_')}.xlsx"`);

    const buffer = await workbook.xlsx.writeBuffer();
    return reply.send(buffer);
  });

  // 6. PUT /api/admin/exams/:id/scoring
  fastify.put('/admin/exams/:id/scoring', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = UpdateScoringSchema.parse(request.body);

    const updateSet: Record<string, any> = {
      passTotal: body.passTotal != null ? String(body.passTotal) : undefined,
      passAssignmentMin: body.passAssignmentMin != null ? String(body.passAssignmentMin) : undefined,
      passExamMin: body.passExamMin != null ? String(body.passExamMin) : undefined,
      strongThreshold: body.strongThreshold != null ? String(body.strongThreshold) : undefined,
      weakThreshold: body.weakThreshold != null ? String(body.weakThreshold) : undefined
    };

    if (body.assignmentMarks != null) {
      updateSet.assignmentMarks = String(body.assignmentMarks);
      if (body.assignmentMarks > 0) {
        updateSet.assignmentMax = '25';
        updateSet.examMax = '75';
        if (body.passExamMin == null) updateSet.passExamMin = '30';
      } else {
        updateSet.assignmentMax = '0';
        updateSet.examMax = '100';
        if (body.passAssignmentMin == null) updateSet.passAssignmentMin = '0';
        if (body.passExamMin == null) updateSet.passExamMin = '40';
      }
    }

    await db.update(schema.exams)
      .set(updateSet)
      .where(eq(schema.exams.id, id));

    // Recompute results immediately & invalidate cached PDFs
    await computeExamResults(id);
    invalidateExamReportCaches(id).catch(() => {});

    return reply.send({ success: true, message: 'Scoring settings updated and results recomputed' });
  });

  // 7. GET /api/admin/exams/:id/analytics (delegates to Service 2 when configured)
  fastify.get('/admin/exams/:id/analytics', async (request, reply) => {
    const { id } = request.params as { id: string };

    try {
      const res = await scorerFetch(`/internal/analysis/${id}`, { timeoutMs: 8000 });
      if (res && res.ok) {
        return reply.send(await res.json());
      }
    } catch (err) {
      fastify.log.warn({ err }, 'Scorer analytics unreachable, falling back to local compute');
    }

    const analytics = await computePostExamAnalytics(id);
    return reply.send(analytics);
  });
};

import { computePostExamAnalytics } from './analytics.js';
import { scorerFetch } from '../../lib/scorer-client.js';

export const autoPrefix = '/api';
export default resultsRoutes;
