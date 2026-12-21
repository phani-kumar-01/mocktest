import { describe, it, expect, beforeAll } from 'vitest';
import { buildApp } from '../../app.js';
import { db, schema } from '../../db/client.js';
import { migrate } from '../../db/migrate.js';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { FastifyInstance } from 'fastify';
import { parseQuestionsExcel } from './index.js';
import ExcelJS from 'exceljs';

describe('Per-Exam Excel Questions Module', () => {
  let app: FastifyInstance;
  let adminSid: string;
  let examId: string;

  beforeAll(async () => {
    process.env.USE_PGLITE = 'true';
    await migrate();
    app = await buildApp();

    const adminPass = await bcrypt.hash('adminpass', 8);
    await db.delete(schema.admins).where(eq(schema.admins.username, 'q_admin'));
    await db.insert(schema.admins).values({
      username: 'q_admin',
      name: 'Question Admin',
      passwordHash: adminPass
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'q_admin', password: 'adminpass' }
    });
    adminSid = loginRes.cookies.find(c => c.name === 'sid')!.value;

    const [exam] = await db.insert(schema.exams).values({
      title: 'Excel Questions Test Exam',
      subject: 'Python',
      status: 'draft',
      durationMinutes: 30,
      questionsPerStudent: 0
    }).returning();
    examId = exam.id;
  });

  it('generates Excel template with proper headers and content-type', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/questions/template.xlsx',
      cookies: { sid: adminSid }
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
  });

  it('parses valid MCQ Excel workbook rows', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Questions');
    ws.addRow(['topic', 'subtopic', 'question', 'code', 'code_lang', 'option_a', 'option_b', 'option_c', 'option_d', 'correct', 'marks', 'negative', 'explanation']);
    ws.addRow(['Lists', 'Indexing', 'What is len([1,2,3])?', '', 'python', '1', '2', '3', '4', 'C', 1, 0, '3 items']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const { validRows, errors } = await parseQuestionsExcel(buf);
    expect(errors.length).toBe(0);
    expect(validRows.length).toBe(1);
    expect(validRows[0].correct).toBe('c');
  });

  it('GET /api/admin/exams/:id/questions returns per-exam questions', async () => {
    await db.insert(schema.examQuestions).values({
      examId,
      topic: 'Basics',
      bodyMd: 'Sample MCQ',
      optionA: 'A',
      optionB: 'B',
      optionC: 'C',
      optionD: 'D',
      correct: 'a'
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${examId}/questions`,
      cookies: { sid: adminSid }
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.total).toBe(1);
    expect(body.questions[0].examId).toBe(examId);
  });

  it('rejects unauthenticated request with 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/exams/${examId}/questions`
    });

    expect(res.statusCode).toBe(401);
  });
});
