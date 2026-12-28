import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import ExcelJS from 'exceljs';
import { eq, sql, asc } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { ExcelQuestionRowSchema, ExcelQuestionRow, KeyPoint } from '@elite/shared';
import { uploadObject, isStorageAvailable } from '../../lib/storage.js';

/**
 * Parse a key_points cell in the format: "point:marks | point:marks".
 */
export function parseKeyPointsCell(raw: string): KeyPoint[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];

  const segments = trimmed.split('|').map(s => s.trim()).filter(Boolean);
  const result: KeyPoint[] = [];

  for (const seg of segments) {
    const colonIdx = seg.lastIndexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`Invalid key_points entry "${seg}". Expected "point:marks".`);
    }
    const text = seg.slice(0, colonIdx).trim();
    const marksRaw = seg.slice(colonIdx + 1).trim();
    const marks = Number(marksRaw);
    if (!text) {
      throw new Error(`Missing key point text in "${seg}".`);
    }
    if (!Number.isFinite(marks) || marks <= 0) {
      throw new Error(`Key point marks must be a positive number in "${seg}".`);
    }
    result.push({ text, marks });
  }

  return result;
}

/**
 * Parse an Excel (.xlsx) buffer of questions (mcq, speak, choose_explain).
 * Supports both legacy 13-column MCQ spreadsheets and extended speaking columns
 * (type, explain_on, prep_seconds, speak_seconds, key_points).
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

  // Build header -> 1-based column index map (case-insensitive)
  const headerMap = new Map<string, number>();
  const headerRow = sheet.getRow(1);
  headerRow.eachCell((cell, colNumber) => {
    const key = String(cell.text || '').trim().toLowerCase();
    if (key) headerMap.set(key, colNumber);
  });

  const colIdx = (name: string, fallbackIdx: number) => headerMap.get(name) ?? fallbackIdx;

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return; // Skip header

    const getText = (name: string, fallback: number, allowMissingHeader = false) => {
      const idx = allowMissingHeader ? headerMap.get(name) : colIdx(name, fallback);
      if (!idx) return '';
      return String(row.getCell(idx).text || '').trim();
    };

    const getRawVal = (name: string, fallback: number, allowMissingHeader = false) => {
      const idx = allowMissingHeader ? headerMap.get(name) : colIdx(name, fallback);
      if (!idx) return undefined;
      return row.getCell(idx).value;
    };

    const questionText = getText('question', 3);
    const optionA = getText('option_a', 6);
    const optionB = getText('option_b', 7);
    const rawType = getText('type', 14, true).toLowerCase() || 'mcq';

    // Skip completely blank rows
    if (!questionText && !optionA && !optionB) {
      return;
    }

    let parsedKeyPoints: KeyPoint[] = [];
    const rawKeyPoints = getText('key_points', 18, true);
    if (rawKeyPoints) {
      try {
        parsedKeyPoints = parseKeyPointsCell(rawKeyPoints);
      } catch (err: any) {
        errors.push({
          row: rowNumber,
          field: 'key_points',
          message: err.message || 'Invalid key_points format'
        });
        return;
      }
    }

    const prepRaw = getRawVal('prep_seconds', 16, true);
    const speakRaw = getRawVal('speak_seconds', 17, true);

    const rawRow = {
      topic: getText('topic', 1) || 'General',
      subtopic: getText('subtopic', 2),
      question: questionText,
      code: getText('code', 4),
      code_lang: getText('code_lang', 5) || 'python',
      option_a: optionA,
      option_b: optionB,
      option_c: getText('option_c', 8),
      option_d: getText('option_d', 9),
      correct: getText('correct', 10).toLowerCase(),
      marks: Number(getRawVal('marks', 11)) || 1,
      negative: Number(getRawVal('negative', 12)) || 0,
      explanation: getText('explanation', 13),
      type: rawType,
      explain_on: getText('explain_on', 15, true).toLowerCase(),
      prep_seconds: prepRaw !== undefined && prepRaw !== null && String(prepRaw).trim() !== '' ? Number(prepRaw) : 30,
      speak_seconds: speakRaw !== undefined && speakRaw !== null && String(speakRaw).trim() !== '' ? Number(speakRaw) : 120,
      key_points: parsedKeyPoints
    };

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

  // 1. GET /api/admin/questions/template.xlsx?type=mcq|speak|choose_explain|typing|mixed
  fastify.get('/admin/questions/template.xlsx', async (request, reply) => {
    const rawType = String(((request.query as any)?.type || 'mixed')).toLowerCase();
    const templateType = ['mcq', 'speak', 'choose_explain', 'typing', 'mixed'].includes(rawType) ? rawType : 'mixed';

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
      { header: 'explanation', key: 'explanation', width: 35 },
      { header: 'type', key: 'type', width: 16 },
      { header: 'explain_on', key: 'explain_on', width: 12 },
      { header: 'prep_seconds', key: 'prep_seconds', width: 14 },
      { header: 'speak_seconds', key: 'speak_seconds', width: 14 },
      { header: 'key_points', key: 'key_points', width: 50 }
    ];

    sheet1.getRow(1).font = { bold: true };

    const mcqRows = [
      {
        topic: 'Lists', subtopic: 'Slicing',
        question: 'What is the output of the following python code snippet?',
        code: 'nums = [10, 20, 30, 40, 50]\nprint(nums[1:4])', code_lang: 'python',
        option_a: '[10, 20, 30]', option_b: '[20, 30, 40]', option_c: '[20, 30, 40, 50]', option_d: '[10, 20, 30, 40]',
        correct: 'B', marks: 1, negative: 0,
        explanation: 'Slicing from index 1 to 4 extracts items at indices 1, 2, and 3.',
        type: 'mcq', explain_on: '', prep_seconds: 0, speak_seconds: 0, key_points: ''
      },
      {
        topic: 'Functions', subtopic: 'Recursion',
        question: 'Which base condition correctly terminates factorial(n)?',
        code: '', code_lang: 'python',
        option_a: 'if n == 0 or n == 1: return 1', option_b: 'if n < 0: return 0', option_c: 'if n == 2: return 2', option_d: 'while n > 0: n -= 1',
        correct: 'A', marks: 2, negative: 0.5,
        explanation: '0! and 1! are both 1, serving as base cases.',
        type: 'mcq', explain_on: '', prep_seconds: 0, speak_seconds: 0, key_points: ''
      },
      {
        topic: 'Dictionaries', subtopic: 'Access',
        question: 'Which method safely returns None when a key is missing in a Python dict?',
        code: '', code_lang: 'python',
        option_a: 'd[key]', option_b: 'd.find(key)', option_c: 'd.get(key)', option_d: 'd.pop(key)',
        correct: 'C', marks: 1, negative: 0,
        explanation: 'dict.get(key) returns None (or a default) without raising KeyError.',
        type: 'mcq', explain_on: '', prep_seconds: 0, speak_seconds: 0, key_points: ''
      }
    ];

    const speakRows = [
      {
        topic: 'Stacks', subtopic: 'Basics',
        question: 'Explain how a stack works and give one real-world example.',
        code: '', code_lang: 'python',
        option_a: '', option_b: '', option_c: '', option_d: '',
        correct: '', marks: 4, negative: 0, explanation: '',
        type: 'speak', explain_on: '', prep_seconds: 30, speak_seconds: 90,
        key_points: 'Last In First Out principle:2 | push and pop operations:1 | valid real-world example:1'
      },
      {
        topic: 'Tuples', subtopic: 'Immutability',
        question: 'How is a Python tuple different from a list?',
        code: '', code_lang: 'python',
        option_a: '', option_b: '', option_c: '', option_d: '',
        correct: '', marks: 2, negative: 0, explanation: '',
        type: 'speak', explain_on: '', prep_seconds: 20, speak_seconds: 60,
        key_points: 'Tuples are immutable:1 | Lists are mutable and use square brackets:1'
      },
      {
        topic: 'HR', subtopic: 'Communication',
        question: 'Introduce yourself and describe one technical project you built.',
        code: '', code_lang: 'text',
        option_a: '', option_b: '', option_c: '', option_d: '',
        correct: '', marks: 3, negative: 0, explanation: '',
        type: 'speak', explain_on: '', prep_seconds: 30, speak_seconds: 120,
        key_points: 'Clear background introduction:1 | Project goal or problem:1 | Your role and tech stack:1'
      }
    ];

    const chooseExplainRows = [
      {
        topic: 'Tuples', subtopic: 'Properties',
        question: 'Which statement about a Python tuple is FALSE? Pick the wrong one and explain why.',
        code: '', code_lang: 'python',
        option_a: 'Tuples are ordered', option_b: 'Tuples allow duplicate values', option_c: 'Tuples are mutable', option_d: 'Tuples support indexing',
        correct: 'C', marks: 2, negative: 0, explanation: 'Tuples are immutable; elements cannot be modified after creation.',
        type: 'choose_explain', explain_on: 'C', prep_seconds: 20, speak_seconds: 60,
        key_points: 'Tuples are immutable:1 | Cannot modify elements after creation:1'
      },
      {
        topic: 'Networks', subtopic: 'TCP vs UDP',
        question: 'Which statement about TCP is FALSE? Pick the wrong option and explain why.',
        code: '', code_lang: 'text',
        option_a: 'TCP is connection-oriented', option_b: 'TCP guarantees delivery order', option_c: 'TCP is connectionless with no handshake', option_d: 'TCP performs error checking',
        correct: 'C', marks: 2, negative: 0, explanation: 'TCP uses a 3-way handshake; UDP is connectionless.',
        type: 'choose_explain', explain_on: 'C', prep_seconds: 20, speak_seconds: 60,
        key_points: 'TCP uses a handshake and is connection-oriented:1 | UDP is connectionless:1'
      }
    ];

    const typingRows = [
      {
        topic: 'Typing', subtopic: 'Speed & Accuracy',
        question: 'Type the passage below accurately within the time limit.',
        code: 'Clean code is simple and direct. Clear names and small functions make programs easy to read, debug, and maintain over time.',
        code_lang: 'text',
        option_a: '', option_b: '', option_c: '', option_d: '',
        correct: '', marks: 5, negative: 0, explanation: 'Scored server-side using WPM and character accuracy.',
        type: 'typing', explain_on: '', prep_seconds: 0, speak_seconds: 0, key_points: ''
      },
      {
        topic: 'Typing', subtopic: 'Python Syntax',
        question: 'Type the following Python function accurately.',
        code: 'def binary_search(arr, target):\n    lo, hi = 0, len(arr) - 1\n    while lo <= hi:\n        mid = (lo + hi) // 2\n        if arr[mid] == target:\n            return mid\n        elif arr[mid] < target:\n            lo = mid + 1\n        else:\n            hi = mid - 1\n    return -1',
        code_lang: 'python',
        option_a: '', option_b: '', option_c: '', option_d: '',
        correct: '', marks: 5, negative: 0, explanation: 'Scored server-side using WPM and character accuracy.',
        type: 'typing', explain_on: '', prep_seconds: 0, speak_seconds: 0, key_points: ''
      }
    ];

    const selectedRows =
      templateType === 'mcq' ? mcqRows
      : templateType === 'speak' ? speakRows
      : templateType === 'choose_explain' ? chooseExplainRows
      : templateType === 'typing' ? typingRows
      : [...mcqRows.slice(0, 2), speakRows[0], chooseExplainRows[0], typingRows[0]];

    for (const row of selectedRows) {
      sheet1.addRow(row);
    }

    for (let r = 2; r <= 500; r++) {
      sheet1.getCell(`J${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"A,B,C,D"'],
        showErrorMessage: true,
        errorTitle: 'Invalid Option',
        error: 'Must be A, B, C, or D (leave blank for speak/typing)'
      };
      sheet1.getCell(`N${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"mcq,speak,choose_explain,typing"'],
        showErrorMessage: true,
        errorTitle: 'Invalid Type',
        error: 'Must be mcq, speak, choose_explain, or typing'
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
    sheet2.addRow({ col: 'code', req: 'NO', desc: 'Optional code snippet. For typing questions, this is the exact passage to type.' });
    sheet2.addRow({ col: 'code_lang', req: 'NO', desc: 'Language for syntax highlighting (default python).' });
    sheet2.addRow({ col: 'option_a..d', req: 'mcq/choose_explain', desc: 'Four distinct options A, B, C, and D.' });
    sheet2.addRow({ col: 'correct', req: 'mcq/choose_explain', desc: 'The correct choice: A, B, C, or D.' });
    sheet2.addRow({ col: 'marks', req: 'NO', desc: 'Score if correct (default 1).' });
    sheet2.addRow({ col: 'negative', req: 'NO', desc: 'Penalty if wrong (default 0).' });
    sheet2.addRow({ col: 'explanation', req: 'NO', desc: 'Explanation shown in student review PDF.' });
    sheet2.addRow({ col: 'type', req: 'NO', desc: 'Question type: mcq (default), speak, choose_explain, or typing.' });
    sheet2.addRow({ col: 'explain_on', req: 'choose_explain', desc: 'Original option key (A/B/C/D) that opens the speaking panel.' });
    sheet2.addRow({ col: 'prep_seconds', req: 'NO', desc: 'Preparation timer before speaking (default 30).' });
    sheet2.addRow({ col: 'speak_seconds', req: 'NO', desc: 'Speaking timer duration (default 120).' });
    sheet2.addRow({ col: 'key_points', req: 'speak/choose_explain', desc: 'Format: "point:marks | point:marks". Required for speaking questions.' });

    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename="Elite_Template_${templateType}.xlsx"`);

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
      type: r.type || 'mcq',
      explainOn: r.type === 'choose_explain' && r.explain_on ? r.explain_on : null,
      prepSeconds: r.prep_seconds ?? 30,
      speakSeconds: r.speak_seconds ?? 120,
      keyPoints: r.key_points && r.key_points.length > 0 ? r.key_points : null,
      optionA: r.type === 'speak' ? null : (r.option_a || null),
      optionB: r.type === 'speak' ? null : (r.option_b || null),
      optionC: r.type === 'speak' ? null : (r.option_c || null),
      optionD: r.type === 'speak' ? null : (r.option_d || null),
      correct: r.type === 'speak' ? null : (r.correct || null),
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

  // 4. PUT /api/admin/exams/:examId/questions/:qid
  fastify.put('/admin/exams/:examId/questions/:qid', async (request, reply) => {
    const { examId, qid } = request.params as { examId: string; qid: string };
    const body = (request.body || {}) as Record<string, any>;

    const [existing] = await db
      .select()
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.id, qid))
      .limit(1);

    if (!existing || existing.examId !== examId) {
      throw new AppError(404, 'NOT_FOUND', 'Question not found in this exam');
    }

    const patch: Partial<typeof schema.examQuestions.$inferInsert> = {};
    if (typeof body.topic === 'string' && body.topic.trim()) patch.topic = body.topic.trim();
    if (body.subtopic !== undefined) patch.subtopic = body.subtopic ? String(body.subtopic).trim() : null;
    if (typeof body.bodyMd === 'string' && body.bodyMd.trim()) patch.bodyMd = body.bodyMd.trim();
    if (body.optionA !== undefined) patch.optionA = body.optionA ? String(body.optionA) : null;
    if (body.optionB !== undefined) patch.optionB = body.optionB ? String(body.optionB) : null;
    if (body.optionC !== undefined) patch.optionC = body.optionC ? String(body.optionC) : null;
    if (body.optionD !== undefined) patch.optionD = body.optionD ? String(body.optionD) : null;
    if (body.correct !== undefined) patch.correct = body.correct ? String(body.correct).toLowerCase() : null;
    if (body.marks !== undefined && Number.isFinite(Number(body.marks))) patch.marks = String(Number(body.marks));
    if (body.prepSeconds !== undefined && Number.isFinite(Number(body.prepSeconds))) patch.prepSeconds = Math.max(0, Math.round(Number(body.prepSeconds)));
    if (body.speakSeconds !== undefined && Number.isFinite(Number(body.speakSeconds))) patch.speakSeconds = Math.max(10, Math.round(Number(body.speakSeconds)));
    if (Array.isArray(body.keyPoints)) patch.keyPoints = body.keyPoints;
    if (body.explanationMd !== undefined) patch.explanationMd = body.explanationMd ? String(body.explanationMd) : null;

    if (Object.keys(patch).length === 0) {
      throw new AppError(400, 'EMPTY_UPDATE', 'No fields provided to update');
    }

    const [updated] = await db
      .update(schema.examQuestions)
      .set(patch)
      .where(eq(schema.examQuestions.id, qid))
      .returning();

    return reply.send(updated);
  });

  // 5. DELETE /api/admin/exams/:examId/questions/:qid
  fastify.delete('/admin/exams/:examId/questions/:qid', async (request, reply) => {
    const { examId, qid } = request.params as { examId: string; qid: string };
    const [existing] = await db
      .select({ id: schema.examQuestions.id, examId: schema.examQuestions.examId })
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.id, qid))
      .limit(1);

    if (!existing || existing.examId !== examId) {
      throw new AppError(404, 'NOT_FOUND', 'Question not found in this exam');
    }

    await db.delete(schema.examQuestions).where(eq(schema.examQuestions.id, qid));
    return reply.status(204).send();
  });
};

export const autoPrefix = '/api';
export default questionsRoutes;
