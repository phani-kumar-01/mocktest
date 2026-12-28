import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { eq, and, sql } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { isAnyExamLive } from '../../jobs/speaking-scorer.js';
import { computeAttemptResults } from '../results/index.js';
import { getObject, isStorageAvailable } from '../../lib/storage.js';
import { getScorerBaseUrl, scorerFetch } from '../../lib/scorer-client.js';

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
      if (flags.some(f => ['contradiction', 'empty_transcript', 'stt_error', 'opposing_term', 'negation', 'borderline'].includes(f))) return 0;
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
    const { finalScore } = (request.body as { finalScore: number }) || {};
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
        status: 'final',
        reviewedBy: admin.username || admin.name || admin.id,
        reviewedAt: now
      })
      .where(eq(schema.spokenAnswers.id, spokenId))
      .returning();

    // Recompute the student's attempt result (totals, pass, grade, topic scores)
    await computeAttemptResults(row.attemptId);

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
