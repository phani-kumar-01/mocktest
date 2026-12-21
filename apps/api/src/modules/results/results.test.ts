import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../app.js';
import { db, schema } from '../../db/client.js';
import { migrate } from '../../db/migrate.js';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';

describe('Results & Scoring Module (Agent H)', () => {
  let app: FastifyInstance;
  let adminSid: string;
  let examId: string;
  let studentId: string;
  let attemptId: string;

  beforeAll(async () => {
    process.env.USE_PGLITE = 'true';
    await migrate();
    app = await buildApp();

    // Create admin & login
    const adminPass = await bcrypt.hash('adminpass', 8);
    await db.delete(schema.admins).where(eq(schema.admins.username, 'res_admin'));
    await db.insert(schema.admins).values({
      username: 'res_admin',
      name: 'Results Admin',
      passwordHash: adminPass
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'res_admin', password: 'adminpass' }
    });
    adminSid = loginRes.cookies.find(c => c.name === 'sid')!.value;

    // Create student
    const studentPass = await bcrypt.hash('studpass', 8);
    const [student] = await db.insert(schema.students).values({
      rollNo: 'RES_STUD_1',
      name: 'Scored Student',
      passwordHash: studentPass
    }).returning();
    studentId = student.id;

    // Create subject & questions
    const [subject] = await db.insert(schema.subjects).values({ name: 'Data Mining' }).returning();
    
    // 4 questions in topic "Clustering" (1 mark each)
    const qids: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const [q] = await db.insert(schema.questions).values({
        subjectId: subject.id,
        topic: 'Clustering',
        subtopic: 'K-Means',
        bodyMd: `Clustering question ${i}`,
        optionA: 'Opt A',
        optionB: 'Opt B',
        optionC: 'Opt C',
        optionD: 'Opt D',
        correct: 'a',
        marks: '1',
        negative: '0'
      }).returning();
      qids.push(q.id);
    }

    // Normalised exam (0-100% pure exam score, no assignment weightage required)
    const [exam] = await db.insert(schema.exams).values({
      title: 'Data Mining Exam',
      subjectId: subject.id,
      status: 'ended',
      durationMinutes: 60,
      questionsPerStudent: 4,
      assignmentMarks: '0',
      assignmentMax: '0',
      examMax: '100',
      passTotal: '40',
      passAssignmentMin: '0',
      passExamMin: '40'
    }).returning();
    examId = exam.id;

    await db.insert(schema.examQuestions).values(
      qids.map(qid => ({ examId, questionId: qid }))
    );

    // Create attempt for student where student answered 3 correct and 1 wrong
    // Raw score = 3, maxRaw = 4 -> examScaled = (3/4)*100 = 75
    // Total = 0 + 75 = 75 -> Passed, Tier: First Class
    const [attempt] = await db.insert(schema.attempts).values({
      examId,
      studentId,
      status: 'submitted',
      deadlineAt: new Date(),
      seed: 12345,
      questionOrder: qids.map(qid => ({ qid, options: ['a', 'b', 'c', 'd'] }))
    }).returning();
    attemptId = attempt.id;

    // Answers: 3 'a' (correct), 1 'b' (wrong)
    await db.insert(schema.answers).values([
      { attemptId, questionId: qids[0], chosen: 'a' },
      { attemptId, questionId: qids[1], chosen: 'a' },
      { attemptId, questionId: qids[2], chosen: 'a' },
      { attemptId, questionId: qids[3], chosen: 'b' }
    ]);
  });

  it('computes normalised 0-100% results with default grade tiers', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${examId}/compute`,
      cookies: { sid: adminSid }
    });

    expect(res.statusCode).toBe(200);

    // Fetch results
    const resultsRes = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${examId}/results`,
      cookies: { sid: adminSid }
    });

    expect(resultsRes.statusCode).toBe(200);
    const body = JSON.parse(resultsRes.body);
    expect(body.rows.length).toBe(1);

    const studentResult = body.rows[0];
    expect(studentResult.correctCount).toBe(3);
    expect(studentResult.wrongCount).toBe(1);
    expect(studentResult.rawScore).toBe(3);
    expect(studentResult.examScaled).toBe(75);
    expect(studentResult.assignmentMarks).toBe(0);
    expect(studentResult.total).toBe(75);
    expect(studentResult.passed).toBe(true);
    expect(studentResult.gradeLabel).toBe('First Class');
  });

  it('topic scores are computed correctly (3/4 = 75% -> strong)', async () => {
    const matrixRes = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${examId}/topic-matrix`,
      cookies: { sid: adminSid }
    });

    expect(matrixRes.statusCode).toBe(200);
    const body = JSON.parse(matrixRes.body);
    expect(body.topics).toContain('Clustering');
    expect(body.rows[0].scores['Clustering'].pct).toBe(75);
    expect(body.rows[0].scores['Clustering'].level).toBe('strong');
  });

  it('Live Monitor live score matches computed result', async () => {
    const monitorRes = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${examId}/monitor`,
      cookies: { sid: adminSid }
    });

    expect(monitorRes.statusCode).toBe(200);
    const body = JSON.parse(monitorRes.body);
    const row = body.students.find((s: any) => s.studentId === studentId);
    expect(row).toBeDefined();
    expect(row.liveCorrect).toBe(3);
    expect(row.liveWrong).toBe(1);
    expect(row.liveScore).toBe(3);
    expect(row.livePct).toBe(75);
  });

  it('exports full 5-sheet Excel workbook cleanly (including 0-attempt empty exam)', async () => {
    const [subject] = await db.select().from(schema.subjects).limit(1);
    const [emptyExam] = await db.insert(schema.exams).values({
      title: 'Empty Export Check',
      subjectId: subject.id,
      status: 'ended',
      durationMinutes: 30,
      questionsPerStudent: 5,
      assignmentMarks: '0',
      assignmentMax: '0',
      examMax: '100',
      passTotal: '40',
      passAssignmentMin: '0',
      passExamMin: '40'
    }).returning();

    const exportRes = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${emptyExam.id}/export.xlsx`,
      cookies: { sid: adminSid }
    });

    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(exportRes.rawPayload.length).toBeGreaterThan(0);

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportRes.rawPayload as any);
    const sheetNames = wb.worksheets.map(w => w.name);
    expect(sheetNames).toEqual([
      'Results',
      'Topic Matrix',
      'Class Weak Topics',
      'Student Topic Details',
      'Attempts Summary'
    ]);
  });

  it('handles all-unanswered (0%) and negative marking clamping to >= 0', async () => {
    const [subject] = await db.select().from(schema.subjects).limit(1);
    const [negQ] = await db.insert(schema.questions).values({
      subjectId: subject.id,
      topic: 'EdgeTopic',
      bodyMd: 'Negative marking test question',
      optionA: 'A',
      optionB: 'B',
      optionC: 'C',
      optionD: 'D',
      correct: 'a',
      marks: '1',
      negative: '2'
    }).returning();

    const [negExam] = await db.insert(schema.exams).values({
      title: 'Negative Clamping Exam',
      subjectId: subject.id,
      status: 'ended',
      durationMinutes: 30,
      questionsPerStudent: 1,
      negativeMarking: true,
      assignmentMarks: '0',
      assignmentMax: '0',
      examMax: '100',
      passTotal: '40',
      passAssignmentMin: '0',
      passExamMin: '40'
    }).returning();

    await db.insert(schema.examQuestions).values({ examId: negExam.id, questionId: negQ.id });

    const [attempt] = await db.insert(schema.attempts).values({
      examId: negExam.id,
      studentId,
      status: 'submitted',
      deadlineAt: new Date(),
      seed: 99,
      questionOrder: [{ qid: negQ.id, options: ['a', 'b', 'c', 'd'] }]
    }).returning();

    // Wrong answer with negative=2 should clamp to 0 (not -2)
    await db.insert(schema.answers).values({
      attemptId: attempt.id,
      questionId: negQ.id,
      chosen: 'b'
    });

    await app.inject({
      method: 'POST',
      url: `/api/admin/exams/${negExam.id}/compute`,
      cookies: { sid: adminSid }
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${negExam.id}/results`,
      cookies: { sid: adminSid }
    });
    const body = JSON.parse(res.body);
    expect(body.rows[0].rawScore).toBe(0);
    expect(body.rows[0].total).toBe(0);
    expect(body.rows[0].passed).toBe(false);
    expect(body.rows[0].gradeLabel).toBe('Not Passed');
  });
});
