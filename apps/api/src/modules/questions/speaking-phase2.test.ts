import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { parseQuestionsExcel, parseKeyPointsCell } from './index.js';

describe('Speaking Exams — Phase 2: Excel Authoring (T04, T05)', () => {
  it('parses key_points format "point:marks | point:marks"', () => {
    const parsed = parseKeyPointsCell('LIFO order:2 | push and pop operations: 1.5');
    expect(parsed).toEqual([
      { text: 'LIFO order', marks: 2 },
      { text: 'push and pop operations', marks: 1.5 }
    ]);
  });

  it('rejects malformed key_points entries', () => {
    expect(parseKeyPointsCell('')).toEqual([]);
    expect(() => parseKeyPointsCell('no marks here')).toThrow();
    expect(() => parseKeyPointsCell('zero marks:0')).toThrow();
    expect(() => parseKeyPointsCell(':2')).toThrow();
  });

  it('T04: old 13-column Excel file without new columns still imports as mcq', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Questions');
    ws.addRow([
      'topic', 'subtopic', 'question', 'code', 'code_lang',
      'option_a', 'option_b', 'option_c', 'option_d',
      'correct', 'marks', 'negative', 'explanation'
    ]);
    ws.addRow([
      'Arrays', 'Indexing', 'What is the time complexity of array lookup?', '', 'python',
      'O(1)', 'O(n)', 'O(log n)', 'O(n^2)', 'A', 1, 0, 'Direct index access.'
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const { validRows, errors } = await parseQuestionsExcel(buf);
    expect(errors).toEqual([]);
    expect(validRows.length).toBe(1);
    expect(validRows[0].type).toBe('mcq');
    expect(validRows[0].correct).toBe('a');
    expect(validRows[0].option_a).toBe('O(1)');
  }, 15000);

  it('imports speak and choose_explain rows cleanly from extended spreadsheet', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Questions');
    ws.addRow([
      'topic', 'subtopic', 'question', 'code', 'code_lang',
      'option_a', 'option_b', 'option_c', 'option_d',
      'correct', 'marks', 'negative', 'explanation',
      'type', 'explain_on', 'prep_seconds', 'speak_seconds', 'key_points'
    ]);
    ws.addRow([
      'Stacks', 'Basics', 'Explain how a stack works in memory.', '', 'python',
      '', '', '', '',
      '', 4, 0, '',
      'speak', '', 20, 90, 'Last In First Out:2 | push and pop operations:2'
    ]);
    ws.addRow([
      'Queues', 'Basics', 'Is a queue LIFO or FIFO? Explain your choice.', '', 'python',
      'LIFO', 'FIFO', 'Random', 'None',
      'B', 3, 0, '',
      'choose_explain', 'B', 15, 60, 'First element inserted is removed first:2'
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const { validRows, errors } = await parseQuestionsExcel(buf);
    expect(errors).toEqual([]);
    expect(validRows.length).toBe(2);

    expect(validRows[0].type).toBe('speak');
    expect(validRows[0].prep_seconds).toBe(20);
    expect(validRows[0].speak_seconds).toBe(90);
    expect(validRows[0].key_points).toEqual([
      { text: 'Last In First Out', marks: 2 },
      { text: 'push and pop operations', marks: 2 }
    ]);

    expect(validRows[1].type).toBe('choose_explain');
    expect(validRows[1].explain_on).toBe('b');
    expect(validRows[1].correct).toBe('b');
  });

  it('T05: rejects speak row without key_points with exact row and field', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Questions');
    ws.addRow([
      'topic', 'subtopic', 'question', 'code', 'code_lang',
      'option_a', 'option_b', 'option_c', 'option_d',
      'correct', 'marks', 'negative', 'explanation',
      'type', 'explain_on', 'prep_seconds', 'speak_seconds', 'key_points'
    ]);
    ws.addRow([
      'Stacks', '', 'Describe stack overflow.', '', 'python',
      '', '', '', '',
      '', 2, 0, '',
      'speak', '', 30, 120, ''
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const { validRows, errors } = await parseQuestionsExcel(buf);
    expect(validRows.length).toBe(0);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].row).toBe(2);
    expect(errors[0].field).toBe('key_points');
  });
});
