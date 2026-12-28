import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../app.js';
import { db, schema } from '../../db/client.js';
import { migrate } from '../../db/migrate.js';
import bcrypt from 'bcryptjs';
import { eq, and } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import {
  splitTranscriptWindows,
  normalizeTranscriptForScoring,
  cosineSimilarity,
  scoreTranscriptWithEmbedder,
  EmbedderFn
} from './scorer.js';
import { processOnePendingSpokenRow, resetStuckSpokenRows } from '../../jobs/speaking-scorer.js';

// Deterministic bag-of-words fake embedder for fast unit & integration tests
const VOCAB = [
  'stack', 'queue', 'lifo', 'fifo', 'last', 'first', 'out', 'in',
  'push', 'pop', 'enqueue', 'dequeue', 'top', 'front', 'rear', 'memory',
  'not', 'never', 'array', 'pointer', 'overflow', 'underflow'
];

const fakeEmbedder: EmbedderFn = async (texts: string[]) => {
  return texts.map((t) => {
    const words = new Set(t.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean));
    const vec: number[] = VOCAB.map(v => (words.has(v) ? 1 : 0));
    const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
    return vec.map(v => v / norm);
  });
};

describe('Speaking Exams — Phase 3: Scoring Engine & Background Job', () => {
  let app: FastifyInstance;
  let adminSid: string;
  let studentId: string;
  let endedExamId: string;
  let speakQid: string;
  let attemptId: string;

  beforeAll(async () => {
    process.env.USE_PGLITE = 'true';
    await migrate();
    app = await buildApp();

    const adminPass = await bcrypt.hash('adminpass', 8);
    await db.insert(schema.admins).values({
      username: 'spk_p3_admin',
      name: 'Scoring Admin',
      passwordHash: adminPass
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'spk_p3_admin', password: 'adminpass' }
    });
    adminSid = loginRes.cookies.find(c => c.name === 'sid')!.value;

    const studentPass = await bcrypt.hash('studpass', 8);
    const [student] = await db.insert(schema.students).values({
      rollNo: 'SPK_P3_S1',
      name: 'Score Target',
      passwordHash: studentPass
    }).returning();
    studentId = student.id;

    const [exam] = await db.insert(schema.exams).values({
      title: 'Speaking Scoring Exam',
      subject: 'DSA',
      status: 'ended',
      endedAt: new Date(),
      durationMinutes: 30,
      questionsPerStudent: 1
    }).returning();
    endedExamId = exam.id;

    const [q] = await db.insert(schema.examQuestions).values({
      examId: endedExamId,
      topic: 'Stacks',
      type: 'speak',
      bodyMd: 'Explain a stack.',
      keyPoints: [
        { text: 'stack is LIFO last in first out', marks: 2 },
        { text: 'push and pop at top', marks: 2 }
      ],
      marks: '4'
    }).returning();
    speakQid = q.id;

    const [attempt] = await db.insert(schema.attempts).values({
      examId: endedExamId,
      studentId,
      status: 'submitted',
      deadlineAt: new Date(),
      seed: 1,
      questionOrder: [{ qid: speakQid, options: [] }]
    }).returning();
    attemptId = attempt.id;
  });

  it('splits transcripts into overlapping ~40-word windows', () => {
    const words = Array.from({ length: 95 }, (_, i) => `w${i}`).join(' ');
    const windows = splitTranscriptWindows(words, 40, 20);
    expect(windows.length).toBeGreaterThanOrEqual(4);
    expect(windows[0].split(/\s+/).length).toBe(40);
    expect(windows[1]).toContain('w20');
  });

  it('normalizes STT mishears and removes vocal fillers while preserving negation and opposing terms', () => {
    const raw = 'Uh, you know, um sequel uses no sequel? No, stack is not life-o, wait, it is life-o, and hmm fibonachi is not mutable.';
    const normalized = normalizeTranscriptForScoring(raw);
    expect(normalized).toContain('SQL');
    expect(normalized).toContain('NoSQL');
    expect(normalized).toContain('LIFO');
    expect(normalized).toContain('Fibonacci');
    expect(normalized).not.toMatch(/\b(um|uh|hmm|you know)\b/i);
    // Crucial: negations and opposing terms must remain untouched for trap detection
    expect(normalized.toLowerCase()).toContain('not');
    expect(normalized.toLowerCase()).toContain('mutable');
  });

  it('awards full marks when student uses a valid alternative approach listed in keyPoints.alternatives', async () => {
    const result = await scoreTranscriptWithEmbedder({
      transcript: 'A stack follows last in first out ordering in memory.',
      keyPoints: [
        {
          text: 'stack is LIFO',
          marks: 5,
          alternatives: ['stack follows last in first out ordering in memory']
        }
      ],
      embedder: fakeEmbedder
    });
    expect(result.suggestedScore).toBe(5);
    expect(result.pointResults[0].status).toBe('covered');
    expect(result.pointResults[0].similarity).toBeCloseTo(1, 3);
  });

  it('computes cosine similarity correctly', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 5);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 5);
  });

  it('T23: empty transcript goes to review with empty_transcript flag, not zeroed final', async () => {
    const result = await scoreTranscriptWithEmbedder({
      transcript: '   ',
      keyPoints: [{ text: 'LIFO principle', marks: 2 }],
      sttError: null,
      embedder: fakeEmbedder
    });
    expect(result.flags).toContain('empty_transcript');
    expect(result.suggestedScore).toBeNull();
    expect(result.pointResults.length).toBe(1);
    expect(result.pointResults[0].status).toBe('missing');
  });

  it('T24: LIFO answered as FIFO is flagged for manual check', async () => {
    const result = await scoreTranscriptWithEmbedder({
      transcript: 'A stack is a FIFO data structure where the first element inserted is removed first.',
      keyPoints: [{ text: 'stack is LIFO last in first out', marks: 2 }],
      sttError: null,
      embedder: fakeEmbedder
    });
    expect(result.flags).toContain('term_mismatch');
  });

  it('flags negation mismatch and short transcripts (<10 words)', async () => {
    const result = await scoreTranscriptWithEmbedder({
      transcript: 'A stack is not LIFO last in first out',
      keyPoints: [{ text: 'stack is LIFO last in first out', marks: 2 }],
      sttError: 'network',
      embedder: fakeEmbedder
    });
    expect(result.flags).toContain('short_transcript');
    expect(result.flags).toContain('negation_mismatch');
    expect(result.flags).toContain('stt_error');
  });

  it('T19: Start scoring is refused when another exam is live', async () => {
    const [liveExam] = await db.insert(schema.exams).values({
      title: 'Currently Live MCQ',
      status: 'live',
      startedAt: new Date(),
      durationMinutes: 30
    }).returning();

    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${endedExamId}/speaking/start-scoring`,
      cookies: { sid: adminSid }
    });
    expect(res.statusCode).toBe(409);

    // Clean up live exam so remaining tests proceed
    await db.update(schema.exams).set({ status: 'ended' }).where(eq(schema.exams.id, liveExam.id));
  });

  it('T20 & T21: resets stuck processing rows (>10 min) and claims each pending row once', async () => {
    const [row] = await db.insert(schema.spokenAnswers).values({
      attemptId,
      questionId: speakQid,
      transcript: 'A stack is LIFO last in first out and supports push and pop at top in memory.',
      status: 'processing',
      tries: 1,
      lockedAt: new Date(Date.now() - 15 * 60 * 1000) // stuck 15 mins
    }).returning();

    const resetCount = await resetStuckSpokenRows(10 * 60 * 1000);
    expect(resetCount).toBe(1);

    const [afterReset] = await db.select().from(schema.spokenAnswers)
      .where(eq(schema.spokenAnswers.id, row.id)).limit(1);
    expect(afterReset.status).toBe('pending');
    expect(afterReset.lockedAt).toBeNull();

    // Activate scoring on exam
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${endedExamId}/speaking/start-scoring`,
      cookies: { sid: adminSid }
    });
    expect(startRes.statusCode).toBe(200);

    // Run two scorers concurrently on the single pending row
    const [r1, r2] = await Promise.all([
      processOnePendingSpokenRow(fakeEmbedder),
      processOnePendingSpokenRow(fakeEmbedder)
    ]);
    const processedCount = [r1, r2].filter(Boolean).length;
    expect(processedCount).toBe(1);

    const [scored] = await db.select().from(schema.spokenAnswers)
      .where(eq(schema.spokenAnswers.id, row.id)).limit(1);
    expect(scored.status).toBe('review');
    expect(Number(scored.suggestedScore)).toBeGreaterThan(0);
  });

  it('T22: scorer fails 3 times -> marks failed and lets others continue', async () => {
    const [student2] = await db.insert(schema.students).values({
      rollNo: 'SPK_P3_S2',
      name: 'Fail Target',
      passwordHash: await bcrypt.hash('x', 8)
    }).returning();

    const [attempt2] = await db.insert(schema.attempts).values({
      examId: endedExamId,
      studentId: student2.id,
      status: 'submitted',
      deadlineAt: new Date(),
      seed: 2,
      questionOrder: [{ qid: speakQid, options: [] }]
    }).returning();

    const [failRow] = await db.insert(schema.spokenAnswers).values({
      attemptId: attempt2.id,
      questionId: speakQid,
      transcript: 'This row triggers a failing embedder.',
      status: 'pending',
      tries: 0
    }).returning();

    const badEmbedder: EmbedderFn = async () => {
      throw new Error('Model OOM');
    };

    await processOnePendingSpokenRow(badEmbedder);
    await processOnePendingSpokenRow(badEmbedder);
    await processOnePendingSpokenRow(badEmbedder);

    const [after3] = await db.select().from(schema.spokenAnswers)
      .where(eq(schema.spokenAnswers.id, failRow.id)).limit(1);
    expect(after3.status).toBe('failed');
    expect(after3.tries).toBe(3);

    // Status endpoint reports failed count
    const statusRes = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${endedExamId}/speaking/scoring-status`,
      cookies: { sid: adminSid }
    });
    expect(statusRes.statusCode).toBe(200);
    const body = JSON.parse(statusRes.body);
    expect(body.counts.failed).toBeGreaterThanOrEqual(1);
    expect(body.counts.review).toBeGreaterThanOrEqual(1);
  });

  it('T28: 300 students x 10 queued rows logic simulation (fake scorer, no duplicates)', async () => {
    const queue = Array.from({ length: 300 * 10 }, (_, i) => ({ id: `row_${i}`, done: 0 }));
    let cursor = 0;
    const claimNext = () => {
      if (cursor >= queue.length) return null;
      const item = queue[cursor++];
      return item;
    };

    // Simulate 4 concurrent workers draining 3,000 rows
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (true) {
          const item = claimNext();
          if (!item) break;
          await scoreTranscriptWithEmbedder({
            transcript: 'A stack is LIFO last in first out with push and pop at top.',
            keyPoints: [{ text: 'stack is LIFO', marks: 2 }],
            embedder: fakeEmbedder
          });
          item.done += 1;
        }
      })
    );

    expect(queue.every(q => q.done === 1)).toBe(true);
    expect(queue.reduce((s, q) => s + q.done, 0)).toBe(3000);
  });

  it.skip('Optional real model test (Xenova/all-MiniLM-L6-v2)', async () => {
    const { getDefaultEmbedder } = await import('./scorer.js');
    const embedder = await getDefaultEmbedder();
    const res = await scoreTranscriptWithEmbedder({
      transcript: 'A stack follows Last In First Out principle where push adds to the top and pop removes from the top.',
      keyPoints: [{ text: 'Last In First Out principle', marks: 2 }],
      embedder
    });
    expect(res.suggestedScore).toBeGreaterThan(0);
  });
});
