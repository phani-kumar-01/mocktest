import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db, schema } from '../apps/api/src/db/client.js';
import { migrate } from '../apps/api/src/db/migrate.js';

interface SpeakingKeyPoint {
  text: string;
  marks: number;
  alternatives?: string[];
}

interface DetailedQuestion {
  id: string;
  number: number;
  type: 'speak';
  topic: string;
  subtopic: string;
  sectionNumber: number;
  sectionId: string;
  roundType: string;
  isImportant: boolean;
  question: string;
  speakingPrompt: string;
  prep_seconds: number;
  speak_seconds: number;
  marks: number;
  negative: number;
  key_points: SpeakingKeyPoint[];
  explanation: string;
}

interface SectionSummary {
  sectionNumber: number;
  id: string;
  title: string;
  roundType: string;
  questionRange: string;
  questionCount: number;
  importantCount: number;
  marksPerQuestion?: number;
  totalMarks?: number;
  passMark?: number;
  durationMinutes?: number;
}

interface SpeakingDetailedDataset {
  sectionSummary: SectionSummary[];
  questions: DetailedQuestion[];
}

const DEFAULT_INPUT = 'C:\\Users\\phani\\Downloads\\TCS_Ninja_Edition_200_Questions_Speaking_Detailed.json';

function parseArgs(argv: string[]) {
  const live = argv.includes('--live');
  const fileArg = argv.find(a => a.startsWith('--file='));
  const filePath = fileArg ? fileArg.slice('--file='.length) : DEFAULT_INPUT;
  return { live, filePath };
}

export async function importTcsNinja10Exams(options?: { filePath?: string; live?: boolean }) {
  const filePath = options?.filePath || DEFAULT_INPUT;
  const makeLive = Boolean(options?.live);

  if (!fs.existsSync(filePath)) {
    throw new Error(`Input JSON not found: ${filePath}`);
  }

  await migrate();

  const raw = fs.readFileSync(filePath, 'utf-8');
  const data = JSON.parse(raw) as SpeakingDetailedDataset;

  if (!Array.isArray(data.sectionSummary) || data.sectionSummary.length !== 10) {
    throw new Error(`Expected 10 sections, found ${data.sectionSummary?.length ?? 0}`);
  }

  // Use existing admin if present (never create/modify credentials)
  const existingAdmins = await db.select({ id: schema.admins.id }).from(schema.admins).limit(1);
  const createdBy = existingAdmins[0]?.id ?? null;

  const imported: Array<{
    sectionNumber: number;
    title: string;
    examId: string;
    status: string;
    questionCount: number;
    totalMarks: number;
    durationMinutes: number;
    replaced: boolean;
  }> = [];

  for (const sec of data.sectionSummary) {
    const sectionQuestions = data.questions.filter(q => q.sectionNumber === sec.sectionNumber);
    if (sectionQuestions.length === 0) {
      throw new Error(`No questions found for section ${sec.sectionNumber}: ${sec.title}`);
    }

    const numLabel = String(sec.sectionNumber).padStart(2, '0');
    const examTitle = `TCS Ninja ${numLabel}: ${sec.title} (${sec.questionRange})`;
    const totalMarks = Math.round(sectionQuestions.reduce((sum, q) => sum + Number(q.marks || 0), 0));
    const durationMinutes = sec.durationMinutes ?? 45;
    const passMark = sec.passMark ?? Math.ceil(totalMarks * 0.4);
    const status = makeLive ? 'live' : 'draft';

    const existing = await db
      .select({ id: schema.exams.id })
      .from(schema.exams)
      .where(eq(schema.exams.title, examTitle))
      .limit(1);

    let examId: string;
    let replaced = false;

    if (existing[0]) {
      examId = existing[0].id;
      replaced = true;
      await db
        .update(schema.exams)
        .set({
          subject: `TCS Ninja Speaking — ${sec.title}`,
          status,
          startedAt: makeLive ? new Date() : null,
          durationMinutes,
          joinPolicy: 'FULL_DURATION',
          questionsPerStudent: 0,
          shuffleQuestions: false,
          shuffleOptions: false,
          negativeMarking: false,
          assignmentMarks: '0',
          assignmentMax: '0',
          examMax: String(totalMarks),
          passTotal: String(passMark),
          passAssignmentMin: '0',
          passExamMin: String(passMark),
          requireSafeBrowser: false,
          sourceFilename: path.basename(filePath)
        })
        .where(eq(schema.exams.id, examId));

      await db.delete(schema.examQuestions).where(eq(schema.examQuestions.examId, examId));
    } else {
      const [created] = await db
        .insert(schema.exams)
        .values({
          title: examTitle,
          subject: `TCS Ninja Speaking — ${sec.title}`,
          status,
          startedAt: makeLive ? new Date() : null,
          durationMinutes,
          joinPolicy: 'FULL_DURATION',
          questionsPerStudent: 0,
          shuffleQuestions: false,
          shuffleOptions: false,
          negativeMarking: false,
          assignmentMarks: '0',
          assignmentMax: '0',
          examMax: String(totalMarks),
          passTotal: String(passMark),
          passAssignmentMin: '0',
          passExamMin: String(passMark),
          requireSafeBrowser: false,
          sourceFilename: path.basename(filePath),
          createdBy
        })
        .returning({ id: schema.exams.id });
      examId = created.id;
    }

    await db.insert(schema.examQuestions).values(
      sectionQuestions.map(q => ({
        examId,
        topic: sec.title,
        subtopic: q.subtopic,
        setName: sec.questionRange,
        concept: q.isImportant ? 'IMPORTANT' : 'CORE',
        type: 'speak',
        bodyMd: q.speakingPrompt,
        codeLang: 'text',
        prepSeconds: q.prep_seconds,
        speakSeconds: q.speak_seconds,
        keyPoints: q.key_points,
        marks: String(q.marks),
        negative: '0',
        explanationMd: q.explanation
      }))
    );

    imported.push({
      sectionNumber: sec.sectionNumber,
      title: examTitle,
      examId,
      status,
      questionCount: sectionQuestions.length,
      totalMarks,
      durationMinutes,
      replaced
    });
  }

  return imported;
}

// Run directly via CLI (e.g. npx tsx scripts/import-tcs-ninja-10-exams.ts [--live] [--file=...])
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isDirectRun) {
  const args = parseArgs(process.argv.slice(2));
  importTcsNinja10Exams(args)
    .then(results => {
      console.log('');
      console.log(`Imported ${results.length} TCS Ninja section exams (${results.reduce((s, r) => s + r.questionCount, 0)} speaking questions total):`);
      for (const r of results) {
        const tag = r.replaced ? 'updated' : 'created';
        console.log(
          `  [${String(r.sectionNumber).padStart(2, '0')}] ${tag.padEnd(7)} | ${r.status.padEnd(5)} | ${r.questionCount} q | ${String(r.totalMarks).padStart(2)} marks | ${r.durationMinutes} min | ${r.title}`
        );
      }
      console.log('');
      process.exit(0);
    })
    .catch(err => {
      console.error('Failed to import TCS Ninja 10 section exams:', err);
      process.exit(1);
    });
}
