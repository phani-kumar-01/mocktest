import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../app.js';
import { db, schema } from '../../db/client.js';
import { migrate } from '../../db/migrate.js';
import bcrypt from 'bcryptjs';
import { eq, and } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import { computeAttemptResults } from '../results/index.js';

describe('Speaking Exams — Phase 4: Teacher Review, Publishing Gate & Recalculation (T25, T26, T27)', () => {
  let app: FastifyInstance;
  let adminSid: string;
  let examId: string;
  let studentId: string;
  let attemptId: string;
  let speakQid: string;
  let spokenId: string;

  beforeAll(async () => {
    process.env.USE_PGLITE = 'true';
    await migrate();
    app = await buildApp();

    const adminPass = await bcrypt.hash('adminpass', 8);
    await db.insert(schema.admins).values({
      username: 'spk_p4_admin',
      name: 'Review Teacher',
      passwordHash: adminPass
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'spk_p4_admin', password: 'adminpass' }
    });
    adminSid = loginRes.cookies.find(c => c.name === 'sid')!.value;

    const studentPass = await bcrypt.hash('studpass', 8);
    const [student] = await db.insert(schema.students).values({
      rollNo: 'SPK_P4_S1',
      name: 'Review Student',
      email: 'review@example.com',
      passwordHash: studentPass
    }).returning();
    studentId = student.id;

    const [exam] = await db.insert(schema.exams).values({
      title: 'Speaking Review Exam',
      subject: 'DSA',
      status: 'ended',
      durationMinutes: 30,
      questionsPerStudent: 1,
      examMax: '100',
      passTotal: '40',
      passExamMin: '40'
    }).returning();
    examId = exam.id;

    const [q] = await db.insert(schema.examQuestions).values({
      examId,
      topic: 'Stacks',
      type: 'speak',
      bodyMd: 'Explain stack operations.',
      keyPoints: [
        { text: 'LIFO principle', marks: 2 },
        { text: 'push and pop', marks: 2 }
      ],
      marks: '4'
    }).returning();
    speakQid = q.id;

    const [attempt] = await db.insert(schema.attempts).values({
      examId,
      studentId,
      status: 'submitted',
      deadlineAt: new Date(),
      seed: 1,
      questionOrder: [{ qid: speakQid, options: [] }]
    }).returning();
    attemptId = attempt.id;

    const [sp] = await db.insert(schema.spokenAnswers).values({
      attemptId,
      questionId: speakQid,
      transcript: 'A stack uses LIFO and supports push and pop.',
      status: 'review',
      suggestedScore: '3'
    }).returning();
    spokenId = sp.id;

    await computeAttemptResults(attemptId);
  });

  it('T25: publish skips pending_review attempts and does not enqueue emails', async () => {
    const [resBefore] = await db.select().from(schema.results)
      .where(eq(schema.results.attemptId, attemptId)).limit(1);
    expect(resBefore.status).toBe('pending_review');

    const pubRes = await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${examId}/publish`,
      cookies: { sid: adminSid }
    });
    expect(pubRes.statusCode).toBe(200);
    const body = JSON.parse(pubRes.body);
    expect(body.enqueuedCount).toBe(0);
    expect(body.skippedPendingReviewCount).toBe(1);

    const queued = await db.select().from(schema.mailQueue)
      .where(and(eq(schema.mailQueue.examId, examId), eq(schema.mailQueue.studentId, studentId)));
    expect(queued.length).toBe(0);
  });

  it('T26: teacher score above maximum or below 0 is rejected', async () => {
    const overRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/speaking/${spokenId}/review`,
      cookies: { sid: adminSid },
      payload: { finalScore: 5 }
    });
    expect(overRes.statusCode).toBe(400);

    const negRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/speaking/${spokenId}/review`,
      cookies: { sid: adminSid },
      payload: { finalScore: -1 }
    });
    expect(negRes.statusCode).toBe(400);
  });

  it('T27: teacher confirms/changes score -> result becomes final, totals/grade/topic recalc, publish now enqueues', async () => {
    const okRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/speaking/${spokenId}/review`,
      cookies: { sid: adminSid },
      payload: { finalScore: 3 }
    });
    expect(okRes.statusCode).toBe(200);
    const body = JSON.parse(okRes.body);
    expect(body.resultStatus).toBe('final');
    expect(body.total).toBe(75); // 3/4 * 100

    const [resRow] = await db.select().from(schema.results)
      .where(eq(schema.results.attemptId, attemptId)).limit(1);
    expect(resRow.status).toBe('final');
    expect(resRow.passed).toBe(true);
    expect(resRow.gradeLabel).toBe('First Class');

    // Change score to 1 -> recalculates to 25% (Not Passed)
    const changeRes = await app.inject({
      method: 'PUT',
      url: `/api/admin/speaking/${spokenId}/review`,
      cookies: { sid: adminSid },
      payload: { finalScore: 1 }
    });
    expect(changeRes.statusCode).toBe(200);
    const [resAfter] = await db.select().from(schema.results)
      .where(eq(schema.results.attemptId, attemptId)).limit(1);
    expect(Number(resAfter.total)).toBe(25);
    expect(resAfter.passed).toBe(false);
    expect(resAfter.gradeLabel).toBe('Not Passed');

    // Publish now enqueues email because status is 'final'
    const pubRes = await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${examId}/publish`,
      cookies: { sid: adminSid }
    });
    expect(pubRes.statusCode).toBe(200);
    expect(JSON.parse(pubRes.body).enqueuedCount).toBe(1);
  });
});
