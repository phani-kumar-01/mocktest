import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { eq } from 'drizzle-orm';
import { db, schema } from '../apps/api/src/db/client.js';

interface ParsedQuestion {
  qNum: number;
  setNum: number;
  topic: string;
  subtopic: string; // Easy | Medium | Hard
  qType: string;    // MCQ | Blank
  bodyMd: string;
  codeLang: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correct: 'a' | 'b' | 'c' | 'd';
}

function detectCodeLang(topic: string, text: string): string {
  const t = `${topic} ${text}`.toLowerCase();
  if (t.includes('python')) return 'python';
  if (t.includes('java')) return 'java';
  if (t.includes('structure of c') || t.includes(' in c') || t.includes('c89') || t.includes('c99') || t.includes('printf') || t.includes('scanf')) return 'c';
  return 'text';
}

function parseAnswerKeys(md: string): Map<number, { letter: 'a' | 'b' | 'c' | 'd'; text: string }> {
  const answerSection = md.split('# Answer Keys')[1];
  if (!answerSection) {
    throw new Error('Could not find "# Answer Keys" section in question_bank.md');
  }

  const map = new Map<number, { letter: 'a' | 'b' | 'c' | 'd'; text: string }>();
  const rowRegex = /\|\s*(\d+)\s*\|\s*([a-d])\)\s*([^|]+?)\s*(?=\|)/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(answerSection)) !== null) {
    const num = parseInt(match[1], 10);
    const letter = match[2].toLowerCase() as 'a' | 'b' | 'c' | 'd';
    const text = match[3].trim();
    map.set(num, { letter, text });
  }
  return map;
}

function parseQuestionBank(md: string): ParsedQuestion[] {
  const answerMap = parseAnswerKeys(md);
  const questionsPart = md.split('# Answer Keys')[0];
  const lines = questionsPart.split(/\r?\n/);

  let currentSet = 0;
  let currentTopic = '';
  let currentDifficulty = '';

  const questions: ParsedQuestion[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();

    const setMatch = line.match(/^#\s*Set\s+(\d+)\b/i);
    if (setMatch) {
      currentSet = parseInt(setMatch[1], 10);
      i++;
      continue;
    }

    const topicMatch = line.match(/^##\s*Topic\s+\d+:\s*(.+)$/i);
    if (topicMatch) {
      currentTopic = topicMatch[1].trim();
      i++;
      continue;
    }

    const diffMatch = line.match(/^###\s*(Easy|Medium|Hard)\b/i);
    if (diffMatch) {
      currentDifficulty = diffMatch[1][0].toUpperCase() + diffMatch[1].slice(1).toLowerCase();
      i++;
      continue;
    }

    const qMatch = line.match(/^\*\*Q(\d+)\.\s*\((MCQ|Blank)\)\*\*\s*(.+)$/i);
    if (qMatch) {
      const qNum = parseInt(qMatch[1], 10);
      const qType = qMatch[2];
      const bodyMd = qMatch[3].trim();

      const opts: Record<'a' | 'b' | 'c' | 'd', string> = { a: '', b: '', c: '', d: '' };
      let j = i + 1;
      while (j < lines.length) {
        const optLine = lines[j].trim();
        if (!optLine) {
          j++;
          if (opts.a && opts.b && opts.c && opts.d) break;
          continue;
        }
        const optMatch = optLine.match(/^([a-d])\)\s*(.+)$/i);
        if (!optMatch) break;
        opts[optMatch[1].toLowerCase() as 'a' | 'b' | 'c' | 'd'] = optMatch[2].trim();
        j++;
      }

      if (!opts.a || !opts.b || !opts.c || !opts.d) {
        throw new Error(`Q${qNum} is missing one or more options (a-d): ${JSON.stringify(opts)}`);
      }

      const ans = answerMap.get(qNum);
      if (!ans) {
        throw new Error(`Q${qNum} has no matching entry in Answer Keys`);
      }

      // Cross-check answer option text loosely (strip backticks for comparison)
      const norm = (s: string) => s.replace(/`/g, '').trim().toLowerCase();
      if (norm(opts[ans.letter]) !== norm(ans.text)) {
        throw new Error(
          `Q${qNum} answer mismatch: key says "${ans.letter}) ${ans.text}" but option ${ans.letter} is "${opts[ans.letter]}"`
        );
      }

      questions.push({
        qNum,
        setNum: currentSet,
        topic: currentTopic,
        subtopic: currentDifficulty,
        qType,
        bodyMd,
        codeLang: detectCodeLang(currentTopic, bodyMd),
        optionA: opts.a,
        optionB: opts.b,
        optionC: opts.c,
        optionD: opts.d,
        correct: ans.letter
      });

      i = j;
      continue;
    }

    i++;
  }

  return questions;
}

async function writeSetExcel(setNum: number, rows: ParsedQuestion[], outPath: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Elite Mock Test';
  const ws = wb.addWorksheet('Questions', { views: [{ state: 'frozen', ySplit: 1 }] });

  ws.columns = [
    { header: 'topic', key: 'topic', width: 28 },
    { header: 'subtopic', key: 'subtopic', width: 12 },
    { header: 'question', key: 'question', width: 60 },
    { header: 'code', key: 'code', width: 20 },
    { header: 'code_lang', key: 'code_lang', width: 12 },
    { header: 'option_a', key: 'option_a', width: 28 },
    { header: 'option_b', key: 'option_b', width: 28 },
    { header: 'option_c', key: 'option_c', width: 28 },
    { header: 'option_d', key: 'option_d', width: 28 },
    { header: 'correct', key: 'correct', width: 10 },
    { header: 'marks', key: 'marks', width: 8 },
    { header: 'negative', key: 'negative', width: 10 },
    { header: 'explanation', key: 'explanation', width: 24 }
  ];
  ws.getRow(1).font = { bold: true };

  for (const q of rows) {
    ws.addRow({
      topic: q.topic,
      subtopic: q.subtopic,
      question: q.bodyMd,
      code: '',
      code_lang: q.codeLang,
      option_a: q.optionA,
      option_b: q.optionB,
      option_c: q.optionC,
      option_d: q.optionD,
      correct: q.correct.toUpperCase(),
      marks: 1,
      negative: 0,
      explanation: `Set ${setNum} • ${q.topic} • ${q.subtopic} (${q.qType})`
    });
  }

  await wb.xlsx.writeFile(outPath);
}

async function main() {
  const mdPath = '/home/candy/Downloads/question_bank.md';
  const md = fs.readFileSync(mdPath, 'utf-8');
  const allQuestions = parseQuestionBank(md);

  console.log(`Parsed ${allQuestions.length} total questions from ${mdPath}`);
  if (allQuestions.length !== 120) {
    throw new Error(`Expected 120 questions, got ${allQuestions.length}`);
  }

  const bySet = new Map<number, ParsedQuestion[]>();
  for (const q of allQuestions) {
    if (!bySet.has(q.setNum)) bySet.set(q.setNum, []);
    bySet.get(q.setNum)!.push(q);
  }

  for (const setNum of [1, 2, 3]) {
    const setRows = bySet.get(setNum) || [];
    if (setRows.length !== 40) {
      throw new Error(`Set ${setNum}: expected 40 questions, got ${setRows.length}`);
    }

    // Export clean Excel copy alongside question_bank.md
    const filename = `question_bank_set_${setNum}.xlsx`;
    const xlsxPath = path.join('/home/candy/Downloads', filename);
    await writeSetExcel(setNum, setRows, xlsxPath);

    // Summarize topics & difficulties
    const topicSummary = new Map<string, number>();
    const diffSummary = new Map<string, number>();
    for (const q of setRows) {
      topicSummary.set(q.topic, (topicSummary.get(q.topic) || 0) + 1);
      diffSummary.set(q.subtopic, (diffSummary.get(q.subtopic) || 0) + 1);
    }

    const title = `Compiler & Languages Mock Test — Set ${setNum}`;
    const subject = 'Compiler Design & Programming Languages';

    // Idempotent replace if exam with exact title already exists
    const existing = await db.select().from(schema.exams).where(eq(schema.exams.title, title));
    for (const oldExam of existing) {
      await db.delete(schema.exams).where(eq(schema.exams.id, oldExam.id));
    }

    const [exam] = await db.insert(schema.exams).values({
      title,
      subject,
      status: 'draft',
      durationMinutes: 40,
      extraMinutes: 0,
      joinPolicy: 'FULL_DURATION',
      questionsPerStudent: setRows.length,
      shuffleQuestions: true,
      shuffleOptions: true,
      negativeMarking: false,
      assignmentMarks: '0',
      assignmentMax: '0',
      examMax: '100',
      passAssignmentMin: '0',
      passExamMin: '40',
      passTotal: '40',
      requireSafeBrowser: true,
      sourceFilename: filename
    }).returning();

    await db.insert(schema.examQuestions).values(
      setRows.map(q => ({
        examId: exam.id,
        topic: q.topic,
        subtopic: q.subtopic,
        concept: q.qType === 'Blank' ? 'Fill in the Blank' : 'MCQ',
        setName: `Set ${setNum}`,
        bodyMd: q.bodyMd,
        codeSnippet: null,
        codeLang: q.codeLang,
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC,
        optionD: q.optionD,
        correct: q.correct,
        marks: '1',
        negative: '0',
        explanationMd: null
      }))
    );

    console.log(`\n✅ Imported Set ${setNum}: "${title}" (${exam.id})`);
    console.log(`   Excel saved: ${xlsxPath}`);
    console.log(`   Questions: ${setRows.length} | Difficulties:`, Object.fromEntries(diffSummary));
    console.log(`   Topics:`, Object.fromEntries(topicSummary));
  }

  process.exit(0);
}

main().catch(err => {
  console.error('❌ Import failed:', err);
  process.exit(1);
});
