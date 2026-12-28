import fastify, { FastifyRequest, FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { eq, sql, and } from 'drizzle-orm';
import * as dotenv from 'dotenv';
import { db, schema } from './db/client.js';
import {
  isAnyExamLive,
  processOnePendingSpokenRow,
  resetStuckSpokenRows
} from './jobs/speaking-scorer.js';
import { getDefaultEmbedder } from './modules/speaking/scorer.js';
import { job as mailQueueJob } from './jobs/mailqueue.js';
import { computePostExamAnalytics } from './modules/results/analytics.js';

dotenv.config();

const PORT = parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';
const SCORER_API_KEY = process.env.SCORER_API_KEY || '';

let isDraining = false;

async function drainScoringQueue() {
  if (isDraining) return;
  isDraining = true;
  try {
    await resetStuckSpokenRows().catch(() => {});
    // Process pending rows one-by-one so crashes lose nothing and RAM stays bounded.
    while (true) {
      if (await isAnyExamLive()) break;
      const didWork = await processOnePendingSpokenRow();
      if (!didWork) break;
    }
  } finally {
    isDraining = false;
  }
}

async function verifyScorerKey(request: FastifyRequest, reply: FastifyReply) {
  if (!SCORER_API_KEY) return; // local dev without key configured
  const headerKey = (request.headers['x-scorer-key'] as string) || '';
  if (headerKey !== SCORER_API_KEY) {
    return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'Invalid x-scorer-key' } });
  }
}

export async function buildScorerApp() {
  const app = fastify({ logger: process.env.NODE_ENV !== 'test' });

  // Allow empty JSON POST bodies (e.g. wake ping from Service 1) without throwing 415/FST_ERR_CTP_EMPTY_JSON_BODY
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body: string | Buffer, done) => {
    const raw = typeof body === 'string' ? body : (body ? body.toString('utf-8') : '');
    if (!raw.trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err: any) {
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  const allowedOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  await app.register(cors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
    credentials: true
  });

  // Render health check & keep-alive ping (unauthenticated)
  app.get('/healthz', async () => {
    const mem = process.memoryUsage();
    return {
      status: 'ok',
      service: 'elite-mocktest-scorer',
      isDraining,
      memoryMb: {
        rss: Math.round(mem.rss / (1024 * 1024)),
        heapUsed: Math.round(mem.heapUsed / (1024 * 1024))
      }
    };
  });

  // Protected internal routes
  app.register(async (internal) => {
    internal.addHook('preHandler', verifyScorerKey);

    // 1. Wake scorer & start draining pending speaking answers for an ended exam
    internal.post('/internal/scoring/:examId/start', async (request, reply) => {
      const { examId } = request.params as { examId: string };

      const [exam] = await db.select({ id: schema.exams.id, status: schema.exams.status })
        .from(schema.exams)
        .where(eq(schema.exams.id, examId))
        .limit(1);

      if (!exam) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Exam not found' } });
      if (exam.status !== 'ended') {
        return reply.status(409).send({ error: { code: 'EXAM_NOT_ENDED', message: 'Scoring only runs after exam ends' } });
      }
      if (await isAnyExamLive()) {
        return reply.status(409).send({ error: { code: 'EXAM_LIVE', message: 'Scoring paused while another exam is live' } });
      }

      await db.update(schema.exams)
        .set({ scoringActive: true })
        .where(eq(schema.exams.id, examId));

      // Fire-and-forget drain loop so HTTP returns immediately
      drainScoringQueue().catch(err => internal.log.error(err, 'Drain loop error'));

      return reply.send({ started: true, examId, isDraining: true });
    });

    // 2. Progress poll (also keeps Service 2 awake while Admin watches progress)
    internal.get('/internal/scoring/:examId/status', async (request, reply) => {
      const { examId } = request.params as { examId: string };

      const [exam] = await db.select({
        id: schema.exams.id,
        status: schema.exams.status,
        scoringActive: schema.exams.scoringActive
      }).from(schema.exams).where(eq(schema.exams.id, examId)).limit(1);
      if (!exam) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Exam not found' } });

      const rows = await db.select({
        status: schema.spokenAnswers.status,
        count: sql<number>`count(*)::int`
      })
        .from(schema.spokenAnswers)
        .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
        .where(eq(schema.attempts.examId, examId))
        .groupBy(schema.spokenAnswers.status);

      const counts = { pending: 0, processing: 0, review: 0, final: 0, failed: 0, total: 0 };
      for (const r of rows) {
        const c = Number(r.count || 0);
        if (r.status in counts) (counts as any)[r.status] = c;
        counts.total += c;
      }

      const mem = process.memoryUsage();
      return reply.send({
        examId,
        examStatus: exam.status,
        scoringActive: Boolean(exam.scoringActive),
        pausedForLiveExam: await isAnyExamLive(),
        isDraining,
        counts,
        memoryMb: {
          rss: Math.round(mem.rss / (1024 * 1024)),
          heapUsed: Math.round(mem.heapUsed / (1024 * 1024))
        }
      });
    });

    // 3. Run / fetch post-exam analytics (offloaded from Service 1)
    internal.post('/internal/analysis/:examId/run', async (request, reply) => {
      const { examId } = request.params as { examId: string };
      const analytics = await computePostExamAnalytics(examId);
      return reply.send(analytics);
    });

    internal.get('/internal/analysis/:examId', async (request, reply) => {
      const { examId } = request.params as { examId: string };
      const analytics = await computePostExamAnalytics(examId);
      return reply.send(analytics);
    });

    // 4. Trigger HTTP-only mail queue drain (Resend / Brevo REST API — no SMTP on Render free tier)
    internal.post('/internal/mail/:examId/dispatch', async (request, reply) => {
      const { examId } = request.params as { examId: string };
      const [pending] = await db.select({ count: sql<number>`count(*)::int` })
        .from(schema.mailQueue)
        .where(and(eq(schema.mailQueue.examId, examId), eq(schema.mailQueue.status, 'pending')));

      mailQueueJob.run().catch(err => internal.log.error(err, 'Mail dispatch error'));
      return reply.send({ triggered: true, examId, pendingCount: Number(pending?.count || 0) });
    });
  });

  return app;
}

async function main() {
  const app = await buildScorerApp();
  await app.listen({ port: PORT, host: HOST });
  console.log(`Scorer & Analytics service listening on http://${HOST}:${PORT}`);

  // Pre-warm Xenova/all-MiniLM-L6-v2 (q8) in the background so /healthz stays instant
  if (process.env.SCORER_PREWARM !== 'false') {
    const t0 = Date.now();
    getDefaultEmbedder()
      .then(() => {
        const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
        console.log(`MiniLM model pre-warmed in ${Date.now() - t0}ms (RSS: ${rssMb} MB)`);
      })
      .catch(err => console.warn('Model pre-warm failed (will retry on first score):', err?.message || err));
  }
}

if (process.argv[1]?.includes('scorer-server')) {
  main().catch(err => {
    console.error('Failed to start scorer server:', err);
    process.exit(1);
  });
}
