import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { eq, and, sql } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { isAnyExamLive } from '../../jobs/speaking-scorer.js';
import { computeAttemptResults } from '../results/index.js';
import { invalidateStudentReportCache } from '../mail/pdf.js';
import { getObject, deleteObject, isStorageAvailable } from '../../lib/storage.js';
import { getScorerBaseUrl, scorerFetch } from '../../lib/scorer-client.js';
import { judgeBatchWithLlm, isLlmJudgeEnabled, getLlmJudgeConfig } from './llm-judge.js';
import { KeyPoint } from '@elite/shared';

interface BatchJudgeJobState {
  running: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  totalBatches: number;
  batchesProcessed: number;
  judgedCount: number;
  ungradedCount: number;
  skippedFinalCount: number;
  skippedEmptyCount: number;
  skippedNoRubricCount: number;
  contradictionCount: number;
  mismatchCount: number;
  provider: string;
  model: string;
  batchSize: number;
}

const batchJudgeJobs = new Map<string, BatchJudgeJobState>();

const speakingRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requireRole('admin'));

  // 0. GET /api/admin/scorer/health (live Service 2 status for Admin Mail & Speaking views)
  fastify.get('/admin/scorer/health', async (_request, reply) => {
    const scorerUrl = getScorerBaseUrl();
    const checkedAt = new Date().toISOString();
    if (!scorerUrl) {
      return reply.send({ configured: false, status: 'not_configured', checkedAt });
    }

    try {
      const res = await scorerFetch('/healthz', { timeoutMs: 5000 });
      if (!res || !res.ok) {
        return reply.send({ configured: true, url: scorerUrl, status: 'sleeping', checkedAt });
      }
      const data = (await res.json()) as { service?: string; isDraining?: boolean; memoryMb?: { rss: number; heapUsed: number } };
      return reply.send({
        configured: true,
        url: scorerUrl,
        status: 'online',
        service: data.service || 'elite-mocktest-scorer',
        isDraining: Boolean(data.isDraining),
        memoryMb: data.memoryMb || null,
        checkedAt
      });
    } catch {
      return reply.send({ configured: true, url: scorerUrl, status: 'sleeping', checkedAt });
    }
  });

  // 1. POST /api/admin/exams/:id/speaking/start-scoring
  fastify.post('/admin/exams/:id/speaking/start-scoring', async (request, reply) => {
    const { id } = request.params as { id: string };

    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    if (exam.status !== 'ended') {
      throw new AppError(409, 'EXAM_NOT_ENDED', 'Speaking scoring can only start after the exam has ended');
    }

    if (await isAnyExamLive()) {
      throw new AppError(409, 'EXAM_LIVE', 'Cannot start speaking scoring while another exam is live');
    }

    await db.update(schema.exams)
      .set({ scoringActive: true })
      .where(eq(schema.exams.id, id));

    // Wake dedicated Service 2 (Scorer & Analytics) if configured
    const scorerWakeTriggered = Boolean(getScorerBaseUrl());
    if (scorerWakeTriggered) {
      scorerFetch(`/internal/scoring/${id}/start`, { method: 'POST', body: {}, timeoutMs: 8000 })
        .catch(err => fastify.log.warn({ err }, 'Failed to wake scorer service'));
    }

    return reply.send({ started: true, examId: id, scorerWakeTriggered });
  });

  // 2. GET /api/admin/exams/:id/speaking/scoring-status
  fastify.get('/admin/exams/:id/speaking/scoring-status', async (request, reply) => {
    const { id } = request.params as { id: string };

    const [exam] = await db.select({
      id: schema.exams.id,
      status: schema.exams.status,
      scoringActive: schema.exams.scoringActive
    }).from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    const rows = await db.select({
      status: schema.spokenAnswers.status,
      count: sql<number>`count(*)::int`
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .where(eq(schema.attempts.examId, id))
      .groupBy(schema.spokenAnswers.status);

    const counts = {
      pending: 0,
      processing: 0,
      review: 0,
      final: 0,
      failed: 0,
      total: 0
    };

    for (const r of rows) {
      const c = Number(r.count || 0);
      if (r.status in counts) {
        (counts as any)[r.status] = c;
      }
      counts.total += c;
    }

    const pausedForLiveExam = await isAnyExamLive();

    return reply.send({
      examId: id,
      examStatus: exam.status,
      scoringActive: Boolean(exam.scoringActive),
      pausedForLiveExam,
      counts
    });
  });

  // 3. GET /api/admin/exams/:id/speaking/reviews
  fastify.get('/admin/exams/:id/speaking/reviews', async (request, reply) => {
    const { id } = request.params as { id: string };

    const rows = await db.select({
      id: schema.spokenAnswers.id,
      attemptId: schema.spokenAnswers.attemptId,
      questionId: schema.spokenAnswers.questionId,
      studentId: schema.attempts.studentId,
      rollNo: schema.students.rollNo,
      studentName: schema.students.name,
      questionBody: schema.examQuestions.bodyMd,
      questionType: schema.examQuestions.type,
      topic: schema.examQuestions.topic,
      maxMarks: schema.examQuestions.marks,
      keyPoints: schema.examQuestions.keyPoints,
      transcript: schema.spokenAnswers.transcript,
      originalTranscript: schema.spokenAnswers.originalTranscript,
      editedTranscript: schema.spokenAnswers.editedTranscript,
      audioKey: schema.spokenAnswers.audioKey,
      durationMs: schema.spokenAnswers.durationMs,
      sttError: schema.spokenAnswers.sttError,
      status: schema.spokenAnswers.status,
      tries: schema.spokenAnswers.tries,
      pointResults: schema.spokenAnswers.pointResults,
      suggestedScore: schema.spokenAnswers.suggestedScore,
      finalScore: schema.spokenAnswers.finalScore,
      reviewedBy: schema.spokenAnswers.reviewedBy,
      reviewedAt: schema.spokenAnswers.reviewedAt,
      teacherNote: schema.spokenAnswers.teacherNote,
      savedAt: schema.spokenAnswers.savedAt
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .innerJoin(schema.examQuestions, eq(schema.spokenAnswers.questionId, schema.examQuestions.id))
      .where(eq(schema.attempts.examId, id));

    // Sort risk-first so teachers review contradictions/flags before clean clears
    const riskScore = (r: (typeof rows)[number]) => {
      if (r.status === 'final') return 4;
      const flags: string[] = Array.isArray((r.pointResults as any)?.flags) ? (r.pointResults as any).flags : [];
      if (flags.some(f => ['contradiction', 'llm_minilm_mismatch', 'empty_transcript', 'stt_error', 'opposing_term', 'negation', 'borderline'].includes(f))) return 0;
      if (flags.length > 0) return 1;
      const max = Number(r.maxMarks || 1);
      const sug = r.suggestedScore != null ? Number(r.suggestedScore) : 0;
      if (sug < max) return 2;
      return 3;
    };

    const sortedReviews = [...rows].sort((a, b) => riskScore(a) - riskScore(b));

    return reply.send({
      examId: id,
      reviews: sortedReviews.map(r => ({
        ...r,
        maxMarks: Number(r.maxMarks || 1),
        suggestedScore: r.suggestedScore != null ? Number(r.suggestedScore) : null,
        finalScore: r.finalScore != null ? Number(r.finalScore) : null,
        reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
        savedAt: r.savedAt ? r.savedAt.toISOString() : null
      }))
    });
  });

  // 6. POST /api/admin/exams/:id/speaking/batch-judge (bulk LLM Judge using A0542 anonymous codes)
  // Converts all unfinalized student answers into clean batches, verifies marks & cross-checks MiniLM,
  // and places results in 'review' for teacher approval (never auto-finalizes blindly).
  // Supports { async: true } to avoid HTTP proxy timeouts on large exams (poll GET .../batch-judge-status).
  fastify.get('/admin/exams/:id/speaking/batch-judge-status', async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = batchJudgeJobs.get(id);
    if (!job) {
      return reply.send({ examId: id, running: false, hasRun: false });
    }
    return reply.send({ examId: id, hasRun: true, ...job });
  });

  fastify.post('/admin/exams/:id/speaking/batch-judge', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body as { includeFinal?: boolean; batchSize?: number; async?: boolean }) || {};
    if (!isLlmJudgeEnabled()) {
      throw new AppError(400, 'LLM_JUDGE_DISABLED', 'Set LLM_JUDGE_PROVIDER and LLM_JUDGE_API_KEY to use bulk LLM judging.');
    }

    if (batchJudgeJobs.get(id)?.running) {
      return reply.status(409).send({
        error: { code: 'BATCH_JUDGE_RUNNING', message: 'OpenRouter batch judging is already running for this exam.' }
      });
    }

    const rows = await db.select({
      id: schema.spokenAnswers.id,
      questionId: schema.spokenAnswers.questionId,
      questionBody: schema.examQuestions.bodyMd,
      maxMarks: schema.examQuestions.marks,
      keyPoints: schema.examQuestions.keyPoints,
      transcript: schema.spokenAnswers.transcript,
      rollNo: schema.students.rollNo,
      status: schema.spokenAnswers.status,
      suggestedScore: schema.spokenAnswers.suggestedScore,
      pointResults: schema.spokenAnswers.pointResults
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .innerJoin(schema.examQuestions, eq(schema.spokenAnswers.questionId, schema.examQuestions.id))
      .where(eq(schema.attempts.examId, id));

    const byQuestion = new Map<string, typeof rows>();
    let skippedFinalCount = 0;
    let skippedEmptyCount = 0;
    let skippedNoRubricCount = 0;

    for (const r of rows) {
      if (r.status === 'final' && !body.includeFinal) {
        skippedFinalCount += 1;
        continue;
      }
      if (!r.transcript?.trim()) {
        skippedEmptyCount += 1;
        continue;
      }
      const list = byQuestion.get(r.questionId) || [];
      list.push(r);
      byQuestion.set(r.questionId, list);
    }

    const cfg = getLlmJudgeConfig();
    const effectiveBatchSize = Math.max(
      1,
      Math.min(body.batchSize ?? (cfg.provider === 'openrouter' ? 25 : 50), 100)
    );

    const eligibleQuestions: (typeof rows)[] = [];
    let totalBatches = 0;
    for (const [, qRows] of byQuestion.entries()) {
      const keyPoints = (Array.isArray(qRows[0].keyPoints) ? qRows[0].keyPoints : []) as KeyPoint[];
      if (keyPoints.length === 0) {
        skippedNoRubricCount += qRows.length;
        continue;
      }
      eligibleQuestions.push(qRows);
      totalBatches += Math.ceil(qRows.length / effectiveBatchSize);
    }

    const jobState: BatchJudgeJobState = {
      running: true,
      startedAt: new Date().toISOString(),
      totalBatches,
      batchesProcessed: 0,
      judgedCount: 0,
      ungradedCount: 0,
      skippedFinalCount,
      skippedEmptyCount,
      skippedNoRubricCount,
      contradictionCount: 0,
      mismatchCount: 0,
      provider: cfg.provider,
      model: cfg.model,
      batchSize: effectiveBatchSize
    };
    batchJudgeJobs.set(id, jobState);

    const runPipeline = async () => {
      try {
        for (const qRows of eligibleQuestions) {
          const sample = qRows[0];
          const keyPoints = (Array.isArray(sample.keyPoints) ? sample.keyPoints : []) as KeyPoint[];

          const verdicts = await judgeBatchWithLlm({
            questionBody: sample.questionBody,
            keyPoints,
            items: qRows.map(r => ({ id: r.id, rollNo: r.rollNo, transcript: r.transcript || '' })),
            batchSize: effectiveBatchSize
          });
          jobState.batchesProcessed += Math.ceil(qRows.length / effectiveBatchSize);

          await Promise.all(qRows.map(async (r) => {
            const verdict = verdicts.get(r.id);
            if (!verdict) {
              jobState.ungradedCount += 1;
              return;
            }

            const maxMarks = Math.max(0, Number(r.maxMarks || 1));
            const clampedScore = Number(Math.max(0, Math.min(maxMarks, verdict.suggestedScore)).toFixed(2));
            const prev = (r.pointResults as Record<string, any>) || {};
            const prevMiniLmScore =
              !Array.isArray(prev.flags) || !prev.flags.includes('llm_judged')
                ? (r.suggestedScore != null ? Number(r.suggestedScore) : null)
                : (typeof prev.minilmScore === 'number' ? prev.minilmScore : null);

            const flags = new Set<string>(Array.isArray(prev.flags) ? prev.flags : []);
            flags.delete('llm_minilm_mismatch');
            flags.add('llm_judged');
            if (verdict.contradiction) {
              flags.add('contradiction');
              jobState.contradictionCount += 1;
            }
            if (prevMiniLmScore != null && maxMarks > 0 && Math.abs(clampedScore - prevMiniLmScore) > maxMarks * 0.25) {
              flags.add('llm_minilm_mismatch');
              jobState.mismatchCount += 1;
            }

            const verifiedVerdict = {
              ...verdict,
              suggestedScore: clampedScore,
              maxMarks,
              verified: true
            };

            await db.update(schema.spokenAnswers)
              .set({
                status: r.status === 'final' ? 'final' : 'review',
                suggestedScore: String(clampedScore),
                pointResults: {
                  ...prev,
                  minilmScore: prevMiniLmScore,
                  flags: Array.from(flags),
                  llmVerdict: verifiedVerdict
                }
              })
              .where(eq(schema.spokenAnswers.id, r.id));
            jobState.judgedCount += 1;
          }));
        }
      } catch (err: any) {
        jobState.error = err?.message || String(err);
      } finally {
        jobState.running = false;
        jobState.finishedAt = new Date().toISOString();
      }
    };

    if (body.async) {
      runPipeline().catch(() => {});
      return reply.status(202).send({ examId: id, async: true, ...jobState });
    }

    await runPipeline();
    return reply.send({ examId: id, ...jobState });
  });

  // 6b. POST /api/admin/exams/:id/speaking/approve-clean (single bulk approval for unflagged review rows)
  fastify.post('/admin/exams/:id/speaking/approve-clean', async (request, reply) => {
    const { id } = request.params as { id: string };
    const admin = request.sessionUser!;

    const rows = await db.select({
      id: schema.spokenAnswers.id,
      attemptId: schema.spokenAnswers.attemptId,
      studentId: schema.attempts.studentId,
      suggestedScore: schema.spokenAnswers.suggestedScore,
      maxMarks: schema.examQuestions.marks,
      pointResults: schema.spokenAnswers.pointResults
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.examQuestions, eq(schema.spokenAnswers.questionId, schema.examQuestions.id))
      .where(and(
        eq(schema.attempts.examId, id),
        eq(schema.spokenAnswers.status, 'review')
      ));

    const cleanRows = rows.filter(r => {
      if (r.suggestedScore == null) return false;
      const flags: string[] = Array.isArray((r.pointResults as any)?.flags) ? (r.pointResults as any).flags : [];
      const warningFlags = flags.filter(f => f !== 'llm_judged');
      return warningFlags.length === 0;
    });

    if (cleanRows.length === 0) {
      return reply.send({ approvedCount: 0, attemptsRecomputed: 0 });
    }

    const now = new Date();
    const reviewer = admin.username || admin.name || admin.id;
    const touchedAttempts = new Set<string>();
    const touchedStudents = new Set<string>();

    await Promise.all(cleanRows.map(async (r) => {
      const maxMarks = Math.max(0, Number(r.maxMarks || 1));
      const clamped = Number(Math.max(0, Math.min(maxMarks, Number(r.suggestedScore))).toFixed(2));
      await db.update(schema.spokenAnswers)
        .set({
          finalScore: String(clamped),
          status: 'final',
          reviewedBy: reviewer,
          reviewedAt: now
        })
        .where(eq(schema.spokenAnswers.id, r.id));
      touchedAttempts.add(r.attemptId);
      touchedStudents.add(r.studentId);
    }));

    for (const attemptId of touchedAttempts) {
      await computeAttemptResults(attemptId);
    }
    for (const studentId of touchedStudents) {
      invalidateStudentReportCache(id, studentId).catch(() => {});
    }

    return reply.send({
      approvedCount: cleanRows.length,
      attemptsRecomputed: touchedAttempts.size
    });
  });

  // 7. GET /api/admin/exams/:id/speaking/calibration (MiniLM vs teacher agreement stats)
  fastify.get('/admin/exams/:id/speaking/calibration', async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db.select({
      suggested: schema.spokenAnswers.suggestedScore,
      final: schema.spokenAnswers.finalScore
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .where(and(eq(schema.attempts.examId, id), eq(schema.spokenAnswers.status, 'final')));

    const pairs = rows.filter(r => r.suggested != null && r.final != null)
      .map(r => ({ s: Number(r.suggested), f: Number(r.final) }));
    if (pairs.length === 0) {
      return reply.send({ reviewedPairs: 0, exactMatchPct: 0, avgAbsDelta: 0, overScored: 0, underScored: 0 });
    }
    const exact = pairs.filter(p => Math.abs(p.s - p.f) < 0.01).length;
    const avgAbsDelta = pairs.reduce((sum, p) => sum + Math.abs(p.s - p.f), 0) / pairs.length;
    const overScored = pairs.filter(p => p.s > p.f + 0.01).length;
    const underScored = pairs.filter(p => p.s < p.f - 0.01).length;
    return reply.send({
      reviewedPairs: pairs.length,
      exactMatchPct: Number(((exact / pairs.length) * 100).toFixed(1)),
      avgAbsDelta: Number(avgAbsDelta.toFixed(2)),
      overScored,
      underScored
    });
  });

  // 8. DELETE /api/admin/exams/:id/speaking/audio (free Neon 5 GB storage after finalization)
  fastify.delete('/admin/exams/:id/speaking/audio', async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await db.select({ id: schema.spokenAnswers.id, audioKey: schema.spokenAnswers.audioKey })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .where(eq(schema.attempts.examId, id));

    let deletedCount = 0;
    for (const r of rows) {
      if (!r.audioKey) continue;
      if (isStorageAvailable) {
        await deleteObject(r.audioKey);
      }
      await db.update(schema.spokenAnswers).set({ audioKey: null }).where(eq(schema.spokenAnswers.id, r.id));
      deletedCount += 1;
    }

    return reply.send({ examId: id, deletedCount });
  });

  // 5. POST /api/admin/exams/:id/speaking/retry-failed
  fastify.post('/admin/exams/:id/speaking/retry-failed', async (request, reply) => {
    const { id } = request.params as { id: string };
    const failedRows = await db.select({ id: schema.spokenAnswers.id })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .where(and(
        eq(schema.attempts.examId, id),
        eq(schema.spokenAnswers.status, 'failed')
      ));

    let retriedCount = 0;
    for (const row of failedRows) {
      await db.update(schema.spokenAnswers)
        .set({ status: 'pending', tries: 0, lockedAt: null })
        .where(eq(schema.spokenAnswers.id, row.id));
      retriedCount += 1;
    }

    if (retriedCount > 0 && getScorerBaseUrl()) {
      scorerFetch(`/internal/scoring/${id}/start`, { method: 'POST', body: {}, timeoutMs: 8000 })
        .catch(err => fastify.log.warn({ err }, 'Failed to wake scorer service for retry'));
    }

    return reply.send({ retriedCount });
  });

  // 4. PUT /api/admin/speaking/:spokenId/review
  fastify.put('/admin/speaking/:spokenId/review', async (request, reply) => {
    const { spokenId } = request.params as { spokenId: string };
    const { finalScore, teacherNote } = (request.body as { finalScore: number; teacherNote?: string }) || {};
    const admin = request.sessionUser!;

    if (typeof finalScore !== 'number' || !Number.isFinite(finalScore)) {
      throw new AppError(400, 'INVALID_SCORE', 'finalScore must be a valid number');
    }

    const [row] = await db.select({
      id: schema.spokenAnswers.id,
      attemptId: schema.spokenAnswers.attemptId,
      maxMarks: schema.examQuestions.marks
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.examQuestions, eq(schema.spokenAnswers.questionId, schema.examQuestions.id))
      .where(eq(schema.spokenAnswers.id, spokenId))
      .limit(1);

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', 'Spoken answer not found');
    }

    const maxMarks = Number(row.maxMarks || 1);
    if (finalScore < 0 || finalScore > maxMarks) {
      throw new AppError(400, 'SCORE_OUT_OF_RANGE', `Score must be between 0 and ${maxMarks}`);
    }

    const now = new Date();
    const [updated] = await db.update(schema.spokenAnswers)
      .set({
        finalScore: String(finalScore),
        teacherNote: typeof teacherNote === 'string' ? teacherNote.trim().slice(0, 500) || null : undefined,
        status: 'final',
        reviewedBy: admin.username || admin.name || admin.id,
        reviewedAt: now
      })
      .where(eq(schema.spokenAnswers.id, spokenId))
      .returning();

    // Recompute the student's attempt result (totals, pass, grade, topic scores)
    await computeAttemptResults(row.attemptId);

    // Invalidate any cached PDF report so the next download/email reflects the finalized score
    const [attemptInfo] = await db.select({
      examId: schema.attempts.examId,
      studentId: schema.attempts.studentId
    })
      .from(schema.attempts)
      .where(eq(schema.attempts.id, row.attemptId))
      .limit(1);
    if (attemptInfo) {
      invalidateStudentReportCache(attemptInfo.examId, attemptInfo.studentId).catch(() => {});
    }

    const [freshResult] = await db.select().from(schema.results)
      .where(eq(schema.results.attemptId, row.attemptId))
      .limit(1);

    return reply.send({
      spokenAnswer: {
        ...updated,
        finalScore: updated.finalScore != null ? Number(updated.finalScore) : null
      },
      resultStatus: freshResult?.status || 'pending_review',
      total: freshResult?.total != null ? Number(freshResult.total) : null
    });
  });

  // 5. GET /api/admin/speaking/:spokenId/audio
  fastify.get('/admin/speaking/:spokenId/audio', async (request, reply) => {
    const { spokenId } = request.params as { spokenId: string };
    const [row] = await db.select({
      audioKey: schema.spokenAnswers.audioKey
    })
      .from(schema.spokenAnswers)
      .where(eq(schema.spokenAnswers.id, spokenId))
      .limit(1);

    if (!row || !row.audioKey) {
      throw new AppError(404, 'NO_AUDIO', 'No audio recording found for this answer');
    }

    if (!isStorageAvailable) {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Object storage is not configured');
    }

    const buf = await getObject(row.audioKey);
    if (!buf) {
      throw new AppError(404, 'AUDIO_NOT_FOUND', 'Audio object not found in storage');
    }

    const mime = row.audioKey.endsWith('.mp4')
      ? 'audio/mp4'
      : row.audioKey.endsWith('.ogg')
        ? 'audio/ogg'
        : 'audio/webm';
    reply.header('Content-Type', mime);
    return reply.send(buf);
  });
};

export const autoPrefix = '/api';
export default speakingRoutes;
