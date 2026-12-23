import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../app.js';
import { db, schema } from '../../db/client.js';
import { migrate } from '../../db/migrate.js';
import bcrypt from 'bcryptjs';
import { eq, and } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import {
  MAX_TRANSCRIPT_LENGTH,
  MAX_AUDIO_BYTES
} from '@elite/shared';

function buildMultipartBody(
  fields: Record<string, string>,
  file?: { fieldName: string; filename: string; contentType: string; data: Buffer }
): { body: Buffer; contentType: string } {
  const boundary = '----VitestBoundary' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];

  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
      )
    );
  }

  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`
      )
    );
    parts.push(file.data);
    parts.push(Buffer.from('\r\n'));
  }

  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`
  };
}

describe('Speaking Exams — Phase 1: Schema, Migration, Capture & Save', () => {
  let app: FastifyInstance;
  let studentSid: string;
  let otherStudentSid: string;
  let studentId: string;
  let examId: string;
  let attemptId: string;
  let speakQid: string;
  let chooseExplainQid: string;
  let mcqQid: string;

  beforeAll(async () => {
    process.env.USE_PGLITE = 'true';
    await migrate();
    app = await buildApp();

    const passHash = await bcrypt.hash('studpass', 8);

    const [s1] = await db.insert(schema.students).values({
      rollNo: 'SPK_S1',
      name: 'Speaker One',
      passwordHash: passHash,
      active: true,
      batch: 'SPK26'
    }).returning();
    studentId = s1.id;

    await db.insert(schema.students).values({
      rollNo: 'SPK_S2',
      name: 'Speaker Two',
      passwordHash: passHash,
      active: true,
      batch: 'SPK26'
    });

    const login1 = await app.inject({
      method: 'POST',
      url: '/api/auth/student/login',
      payload: { rollNo: 'SPK_S1', password: 'studpass' }
    });
    studentSid = login1.cookies.find(c => c.name === 'sid')!.value;

    const login2 = await app.inject({
      method: 'POST',
      url: '/api/auth/student/login',
      payload: { rollNo: 'SPK_S2', password: 'studpass' }
    });
    otherStudentSid = login2.cookies.find(c => c.name === 'sid')!.value;

    const [exam] = await db.insert(schema.exams).values({
      title: 'Speaking Viva Test',
      subject: 'DSA',
      status: 'live',
      startedAt: new Date(),
      durationMinutes: 30,
      questionsPerStudent: 3,
      joinPolicy: 'FIXED_END',
      batchFilter: 'SPK26',
      shuffleOptions: true
    }).returning();
    examId = exam.id;

    const [qMcq] = await db.insert(schema.examQuestions).values({
      examId,
      topic: 'Arrays',
      bodyMd: 'What is array lookup complexity?',
      optionA: 'O(1)',
      optionB: 'O(n)',
      optionC: 'O(log n)',
      optionD: 'O(n^2)',
      correct: 'a',
      marks: '1'
    }).returning();
    mcqQid = qMcq.id;

    const [qSpeak] = await db.insert(schema.examQuestions).values({
      examId,
      topic: 'Stacks',
      type: 'speak',
      prepSeconds: 15,
      speakSeconds: 60,
      bodyMd: 'Explain how a stack works.',
      keyPoints: [
        { text: 'Last In First Out principle', marks: 2 },
        { text: 'push and pop operations', marks: 2 }
      ],
      marks: '4'
    }).returning();
    speakQid = qSpeak.id;

    const [qChoose] = await db.insert(schema.examQuestions).values({
      examId,
      topic: 'Queues',
      type: 'choose_explain',
      explainOn: 'b',
      prepSeconds: 20,
      speakSeconds: 90,
      bodyMd: 'Is a queue LIFO or FIFO? Explain why.',
      optionA: 'LIFO',
      optionB: 'FIFO',
      optionC: 'Random',
      optionD: 'None',
      correct: 'b',
      keyPoints: [
        { text: 'First element inserted is removed first', marks: 2 }
      ],
      marks: '3'
    }).returning();
    chooseExplainQid = qChoose.id;
  });

  it('T02: migrate() is safe to run twice over existing data with no data lost', async () => {
    await expect(migrate()).resolves.not.toThrow();

    const qs = await db.select().from(schema.examQuestions)
      .where(eq(schema.examQuestions.examId, examId));
    expect(qs.length).toBe(3);
    const speak = qs.find(q => q.id === speakQid);
    expect(speak?.type).toBe('speak');
    expect(speak?.optionA).toBeNull();
    expect(speak?.correct).toBeNull();
    expect(speak?.prepSeconds).toBe(15);
    expect(speak?.speakSeconds).toBe(60);
  });

  it('T06 & T08: GET /api/student/attempts/:id includes type/explainOn/timers, preserves original keys when shuffled, and NEVER leaks keyPoints or correct', async () => {
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/student/exams/${examId}/start`,
      cookies: { sid: studentSid }
    });
    expect(startRes.statusCode).toBe(201);
    attemptId = JSON.parse(startRes.body).attemptId;

    const res = await app.inject({
      method: 'GET',
      url: `/api/student/attempts/${attemptId}`,
      cookies: { sid: studentSid }
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);

    for (const q of body.questions) {
      expect(q).not.toHaveProperty('correct');
      expect(q).not.toHaveProperty('keyPoints');
      expect(q).not.toHaveProperty('key_points');
      expect(q).not.toHaveProperty('topic');
      expect(q).not.toHaveProperty('subtopic');
    }

    const speak = body.questions.find((q: any) => q.qid === speakQid);
    expect(speak.type).toBe('speak');
    expect(speak.prepSeconds).toBe(15);
    expect(speak.speakSeconds).toBe(60);
    expect(speak.options).toEqual([]);

    const choose = body.questions.find((q: any) => q.qid === chooseExplainQid);
    expect(choose.type).toBe('choose_explain');
    expect(choose.explainOn).toBe('b');
    // Regardless of shuffled display position, the option with text 'FIFO' carries original key 'b'
    const fifoOpt = choose.options.find((o: any) => o.text === 'FIFO');
    expect(fifoOpt).toBeDefined();
    expect(fifoOpt.key).toBe('b');
  });

  it('T12 & T13: PUT /api/student/attempts/:id/spoken/:qid saves idempotently (JSON + multipart) and preserves sttError', async () => {
    // First save via JSON
    const res1 = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      payload: {
        transcript: 'A stack follows LIFO order.',
        durationMs: 12000,
        sttError: 'network'
      }
    });
    expect(res1.statusCode).toBe(200);
    expect(JSON.parse(res1.body).saved).toBe(true);

    // Retry / update via multipart with audio blob
    const fakeAudio = Buffer.alloc(1024, 0x42);
    const mp = buildMultipartBody(
      {
        transcript: 'A stack follows LIFO order and supports push and pop.',
        durationMs: '15000',
        sttError: 'network'
      },
      {
        fieldName: 'audio',
        filename: 'answer.webm',
        contentType: 'audio/webm',
        data: fakeAudio
      }
    );

    const res2 = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      headers: { 'content-type': mp.contentType },
      payload: mp.body
    });
    expect(res2.statusCode).toBe(200);
    expect(JSON.parse(res2.body).saved).toBe(true);

    // Only ONE row exists for (attemptId, speakQid)
    const rows = await db.select().from(schema.spokenAnswers)
      .where(and(
        eq(schema.spokenAnswers.attemptId, attemptId),
        eq(schema.spokenAnswers.questionId, speakQid)
      ));
    expect(rows.length).toBe(1);
    expect(rows[0].transcript).toBe('A stack follows LIFO order and supports push and pop.');
    expect(rows[0].sttError).toBe('network');
    expect(rows[0].durationMs).toBe(15000);
    expect(rows[0].status).toBe('pending');
  });

  it('T14: Refresh mid-exam returns saved spoken answers without leaking scores/pointResults', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/student/attempts/${attemptId}`,
      cookies: { sid: studentSid }
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.spokenAnswers[speakQid]).toBeDefined();
    expect(body.spokenAnswers[speakQid].transcript).toContain('push and pop');
    expect(body.spokenAnswers[speakQid]).not.toHaveProperty('pointResults');
    expect(body.spokenAnswers[speakQid]).not.toHaveProperty('suggestedScore');
    expect(body.spokenAnswers[speakQid]).not.toHaveProperty('finalScore');
  });

  it('T17: Another student attempt ID is refused', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: otherStudentSid },
      payload: { transcript: 'Hijack attempt' }
    });
    expect(res.statusCode).toBe(404);
  });

  it('T18: Over-long transcript (>10000 chars), oversized audio (>5MB), and late save (>30s grace) are refused', async () => {
    // 1. Over-long transcript
    const longRes = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      payload: { transcript: 'a'.repeat(MAX_TRANSCRIPT_LENGTH + 1) }
    });
    expect(longRes.statusCode).toBe(400);

    // 2. Oversized audio
    const hugeAudio = Buffer.alloc(MAX_AUDIO_BYTES + 1024, 0x11);
    const mp = buildMultipartBody(
      { transcript: 'Valid transcript' },
      {
        fieldName: 'audio',
        filename: 'big.webm',
        contentType: 'audio/webm',
        data: hugeAudio
      }
    );
    const bigRes = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      headers: { 'content-type': mp.contentType },
      payload: mp.body
    });
    expect([400, 413]).toContain(bigRes.statusCode);

    // 3. Within 30s grace IS allowed
    const [origAttempt] = await db.select().from(schema.attempts)
      .where(eq(schema.attempts.id, attemptId)).limit(1);
    await db.update(schema.attempts)
      .set({ deadlineAt: new Date(Date.now() - 10_000) })
      .where(eq(schema.attempts.id, attemptId));

    const graceRes = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      payload: { transcript: 'Saved within 30s grace period.' }
    });
    expect(graceRes.statusCode).toBe(200);

    // 4. Past 30s grace IS refused
    await db.update(schema.attempts)
      .set({ deadlineAt: new Date(Date.now() - 45_000) })
      .where(eq(schema.attempts.id, attemptId));

    const lateRes = await app.inject({
      method: 'PUT',
      url: `/api/student/attempts/${attemptId}/spoken/${speakQid}`,
      cookies: { sid: studentSid },
      payload: { transcript: 'Too late.' }
    });
    expect(lateRes.statusCode).toBe(403);

    // Restore deadline for subsequent tests
    await db.update(schema.attempts)
      .set({ deadlineAt: origAttempt.deadlineAt })
      .where(eq(schema.attempts.id, attemptId));
  });

  it('T16: Submitting attempt keeps saved spoken answers and marks result pending_review', async () => {
    const submitRes = await app.inject({
      method: 'POST',
      url: `/api/student/attempts/${attemptId}/submit`,
      cookies: { sid: studentSid }
    });
    expect(submitRes.statusCode).toBe(200);

    const spokenRows = await db.select().from(schema.spokenAnswers)
      .where(eq(schema.spokenAnswers.attemptId, attemptId));
    expect(spokenRows.length).toBe(1);
    expect(spokenRows[0].transcript).toBe('Saved within 30s grace period.');

    const [resRow] = await db.select().from(schema.results)
      .where(eq(schema.results.attemptId, attemptId)).limit(1);
    expect(resRow).toBeDefined();
    expect(resRow.status).toBe('pending_review');
  });
});
