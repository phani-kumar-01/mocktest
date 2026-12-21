import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import ExcelJS from 'exceljs';
import { eq, sql, asc } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { ExcelQuestionRowSchema, ExcelQuestionRow } from '@elite/shared';
import { uploadObject, isStorageAvailable } from '../../lib/storage.js';

/**
 * Parse an Excel (.xlsx) buffer of MCQ questions.
 * Supports the standard template columns (topic, subtopic, question, code, code_lang,
 * option_a, option_b, option_c, option_d, correct, marks, negative, explanation).
 */
export async function parseQuestionsExcel(fileBuffer: Buffer): Promise<{
  validRows: ExcelQuestionRow[];
  errors: { row: number; field: string; message: string }[];
}> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(fileBuffer as any);

  const sheet = workbook.getWorksheet('Questions') || workbook.worksheets[0];
  if (!sheet) {
    throw new AppError(400, 'INVALID_SHEET', 'No worksheet found in Excel file');
  }

  const errors: { row: number; field: string; message: string }[] = [];
  const validRows: ExcelQuestionRow[] = [];
  const seenQuestions = new Set<string>();

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return; // Skip header

    const rawRow = {
      topic: String(row.getCell(1).text || '').trim() || 'General',
      subtopic: String(row.getCell(2).text || '').trim(),
      question: String(row.getCell(3).text || '').trim(),
      code: String(row.getCell(4).text || '').trim(),
      code_lang: String(row.getCell(5).text || 'python').trim(),
      option_a: String(row.getCell(6).text || '').trim(),
      option_b: String(row.getCell(7).text || '').trim(),
      option_c: String(row.getCell(8).text || '').trim(),
      option_d: String(row.getCell(9).text || '').trim(),
      correct: String(row.getCell(10).text || '').trim().toLowerCase(),
      marks: Number(row.getCell(11).value) || 1,
      negative: Number(row.getCell(12).value) || 0,
      explanation: String(row.getCell(13).text || '').trim()
    };

    // Skip completely blank rows
    if (!rawRow.question && !rawRow.option_a && !rawRow.option_b) {
      return;
    }

    const parseResult = ExcelQuestionRowSchema.safeParse(rawRow);
    if (!parseResult.success) {
      for (const err of parseResult.error.errors) {
        errors.push({
          row: rowNumber,
          field: err.path.join('.'),
          message: err.message
        });
      }
      return;
    }

    const key = parseResult.data.question.toLowerCase();
    if (seenQuestions.has(key)) {
      errors.push({
        row: rowNumber,
        field: 'question',
        message: 'Duplicate question text within file'
      });
      return;
    }

    seenQuestions.add(key);
    validRows.push(parseResult.data);
  });

  return { validRows, errors };
}

const questionsRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requireRole('admin'));

  // 1. GET /api/admin/questions/template.xlsx
  fastify.get('/admin/questions/template.xlsx', async (_request, reply) => {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Elite Mock Test';

    const sheet1 = workbook.addWorksheet('Questions', {
      views: [{ state: 'frozen', ySplit: 1 }]
    });

    sheet1.columns = [
      { header: 'topic', key: 'topic', width: 20 },
      { header: 'subtopic', key: 'subtopic', width: 20 },
      { header: 'question', key: 'question', width: 45 },
      { header: 'code', key: 'code', width: 40 },
      { header: 'code_lang', key: 'code_lang', width: 15 },
      { header: 'option_a', key: 'option_a', width: 25 },
      { header: 'option_b', key: 'option_b', width: 25 },
      { header: 'option_c', key: 'option_c', width: 25 },
      { header: 'option_d', key: 'option_d', width: 25 },
      { header: 'correct', key: 'correct', width: 12 },
      { header: 'marks', key: 'marks', width: 10 },
      { header: 'negative', key: 'negative', width: 10 },
      { header: 'explanation', key: 'explanation', width: 35 }
    ];

    sheet1.getRow(1).font = { bold: true };

    sheet1.addRow({
      topic: 'Lists',
      subtopic: 'Slicing',
      question: 'What is the output of the following python code snippet?',
      code: 'nums = [10, 20, 30, 40, 50]\nprint(nums[1:4])',
      code_lang: 'python',
      option_a: '[10, 20, 30]',
      option_b: '[20, 30, 40]',
      option_c: '[20, 30, 40, 50]',
      option_d: '[10, 20, 30, 40]',
      correct: 'B',
      marks: 1,
      negative: 0,
      explanation: 'Slicing from index 1 to 4 extracts items at indices 1, 2, and 3.'
    });

    sheet1.addRow({
      topic: 'Functions',
      subtopic: 'Recursion',
      question: 'Which base condition correctly terminates factorial(n)?',
      code: '',
      code_lang: 'python',
      option_a: 'if n == 0 or n == 1: return 1',
      option_b: 'if n < 0: return 0',
      option_c: 'if n == 2: return 2',
      option_d: 'while n > 0: n -= 1',
      correct: 'A',
      marks: 2,
      negative: 0.5,
      explanation: '0! and 1! are both 1, serving as base cases.'
    });

    for (let r = 2; r <= 500; r++) {
      sheet1.getCell(`J${r}`).dataValidation = {
        type: 'list',
        allowBlank: false,
        formulae: ['"A,B,C,D"'],
        showErrorMessage: true,
        errorTitle: 'Invalid Option',
        error: 'Must be A, B, C, or D'
      };
    }

    const sheet2 = workbook.addWorksheet('Instructions');
    sheet2.columns = [
      { header: 'Column', key: 'col', width: 15 },
      { header: 'Required', key: 'req', width: 12 },
      { header: 'Description', key: 'desc', width: 60 }
    ];
    sheet2.getRow(1).font = { bold: true };
    sheet2.addRow({ col: 'topic', req: 'YES', desc: 'Main subject topic, e.g. Lists, Loops, Functions (defaults to General)' });
    sheet2.addRow({ col: 'subtopic', req: 'NO', desc: 'Subtopic/concept name' });
    sheet2.addRow({ col: 'question', req: 'YES', desc: 'Full question text. Markdown supported.' });
    sheet2.addRow({ col: 'code', req: 'NO', desc: 'Optional code snippet. Preserves line breaks.' });
    sheet2.addRow({ col: 'code_lang', req: 'NO', desc: 'Language for syntax highlighting (default python).' });
    sheet2.addRow({ col: 'option_a..d', req: 'YES', desc: 'Four distinct options A, B, C, and D.' });
    sheet2.addRow({ col: 'correct', req: 'YES', desc: 'The correct choice: A, B, C, or D.' });
    sheet2.addRow({ col: 'marks', req: 'NO', desc: 'Score if correct (default 1).' });
    sheet2.addRow({ col: 'negative', req: 'NO', desc: 'Penalty if wrong (default 0).' });
    sheet2.addRow({ col: 'explanation', req: 'NO', desc: 'Explanation shown in student review PDF.' });

    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="Elite_Questions_Template.xlsx"');

    const buffer = await workbook.xlsx.writeBuffer();
    return reply.send(buffer);
  });

  // 2. POST /api/admin/exams/:examId/questions/import
  // Directly replaces the exam's MCQ questions from an uploaded Excel (.xlsx) sheet.
  fastify.post('/admin/exams/:examId/questions/import', async (request, reply) => {
    const { examId } = request.params as { examId: string };

    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, examId)).limit(1);
    if (!exam) {
      throw new AppError(404, 'NOT_FOUND', 'Exam not found');
    }
    if (exam.status !== 'draft') {
      throw new AppError(400, 'CANNOT_MODIFY_POOL', 'Cannot replace questions after an exam has started');
    }

    const data = await request.file();
    if (!data) {
      throw new AppError(400, 'NO_FILE', 'Excel (.xlsx) file is required');
    }

    const fileBuffer = await data.toBuffer();
    const { validRows, errors } = await parseQuestionsExcel(fileBuffer);

    if (validRows.length === 0) {
      const firstErr = errors[0]?.message || 'No valid MCQ rows found in Excel file';
      throw new AppError(400, 'INVALID_EXCEL', firstErr);
    }

    const rowsToInsert = validRows.map(r => ({
      examId,
      topic: r.topic || 'General',
      subtopic: r.subtopic || null,
      bodyMd: r.question,
      codeSnippet: r.code || null,
      codeLang: r.code_lang || 'python',
      optionA: r.option_a,
      optionB: r.option_b,
      optionC: r.option_c,
      optionD: r.option_d,
      correct: r.correct,
      marks: String(r.marks),
      negative: String(r.negative),
      explanationMd: r.explanation || null
    }));

    // Replace this exam's questions atomically and update sourceFilename + default questionsPerStudent
    const nextQuestionsPerStudent =
      !exam.questionsPerStudent || exam.questionsPerStudent <= 0 || exam.questionsPerStudent > rowsToInsert.length
        ? rowsToInsert.length
        : exam.questionsPerStudent;

    await db.transaction(async (tx) => {
      await tx.delete(schema.examQuestions).where(eq(schema.examQuestions.examId, examId));

      for (let i = 0; i < rowsToInsert.length; i += 100) {
        await tx.insert(schema.examQuestions).values(rowsToInsert.slice(i, i + 100));
      }

      await tx.update(schema.exams)
        .set({
          sourceFilename: data.filename,
          questionsPerStudent: nextQuestionsPerStudent
        })
        .where(eq(schema.exams.id, examId));
    });

    // Archive original spreadsheet to Neon Object Storage (best-effort)
    if (isStorageAvailable) {
      uploadObject(
        `exams/${examId}/${data.filename}`,
        fileBuffer,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      ).catch((err) => {
        fastify.log.warn({ err }, 'Failed to archive exam spreadsheet to Neon Object Storage');
      });
    }

    return reply.send({
      examId,
      filename: data.filename,
      importedCount: rowsToInsert.length,
      questionsPerStudent: nextQuestionsPerStudent,
      errorsCount: errors.length,
      errors
    });
  });

  // 3. GET /api/admin/exams/:examId/questions
  // Returns all MCQ questions belonging to this specific exam + topic summary.
  fastify.get('/admin/exams/:examId/questions', async (request, reply) => {
    const { examId } = request.params as { examId: string };
    const [exam] = await db.select({ id: schema.exams.id, sourceFilename: schema.exams.sourceFilename })
      .from(schema.exams)
      .where(eq(schema.exams.id, examId))
      .limit(1);
    if (!exam) {
      throw new AppError(404, 'NOT_FOUND', 'Exam not found');
    }

    const rows = await db.select()
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.examId, examId))
      .orderBy(asc(schema.examQuestions.createdAt));

    const topicCounts = await db.select({
      topic: schema.examQuestions.topic,
      count: sql<number>`count(*)::int`
    })
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.examId, examId))
      .groupBy(schema.examQuestions.topic)
      .orderBy(asc(schema.examQuestions.topic));

    return reply.send({
      examId,
      sourceFilename: exam.sourceFilename,
      total: rows.length,
      topics: topicCounts,
      questions: rows
    });
  });
};

export const autoPrefix = '/api';
export default questionsRoutes;
