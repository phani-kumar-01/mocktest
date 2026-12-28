import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { db, schema } from '../apps/api/src/db/client.js';
import { migrate } from '../apps/api/src/db/migrate.js';

async function main() {
  await migrate();

  // 1. Ensure admin exists (never reset existing credentials)
  const adminUsername = process.env.ADMIN_USERNAME || 'elite';
  const adminPassword = process.env.ADMIN_PASSWORD || 'elite@123';
  const existingAdmins = await db.select().from(schema.admins).where(eq(schema.admins.username, adminUsername)).limit(1);
  let adminId = existingAdmins[0]?.id;
  if (!adminId) {
    const hash = await bcrypt.hash(adminPassword, 8);
    const [created] = await db.insert(schema.admins)
      .values({ username: adminUsername, name: 'Demo Admin', passwordHash: hash })
      .returning({ id: schema.admins.id });
    adminId = created.id;
  }

  // 2. Ensure test student CS21001 exists
  const rollNo = 'CS21001';
  const existingStudent = await db.select().from(schema.students).where(eq(schema.students.rollNo, rollNo)).limit(1);
  if (!existingStudent[0]) {
    const hash = await bcrypt.hash(rollNo, 8);
    await db.insert(schema.students).values({
      rollNo,
      name: 'Demo Student',
      email: 'demo@sasi.ac.in',
      batch: 'TEST',
      passwordHash: hash,
      active: true
    });
  }

  // 3. Create (or reset) live Speaking & Mixed Demo Exam
  const title = 'Speaking & Mixed Demo Exam';
  const existingExam = await db.select().from(schema.exams).where(eq(schema.exams.title, title)).limit(1);
  let examId = existingExam[0]?.id;

  if (examId) {
    await db.delete(schema.exams).where(eq(schema.exams.id, examId));
  }

  const [exam] = await db.insert(schema.exams).values({
    title,
    subject: 'Python & Communication Demo',
    status: 'live',
    startedAt: new Date(),
    durationMinutes: 30,
    joinPolicy: 'FULL_DURATION',
    questionsPerStudent: 0,
    shuffleQuestions: false,
    shuffleOptions: false,
    negativeMarking: false,
    batchFilter: 'TEST',
    assignmentMarks: '0',
    assignmentMax: '0',
    examMax: '100',
    passTotal: '40',
    requireSafeBrowser: false,
    createdBy: adminId
  }).returning();
  examId = exam.id;

  await db.insert(schema.examQuestions).values([
    {
      examId,
      topic: 'Lists',
      subtopic: 'Slicing',
      type: 'mcq',
      bodyMd: 'What is the output of `nums[1:4]` when `nums = [10, 20, 30, 40, 50]`?',
      codeSnippet: 'nums = [10, 20, 30, 40, 50]\nprint(nums[1:4])',
      codeLang: 'python',
      optionA: '[10, 20, 30]',
      optionB: '[20, 30, 40]',
      optionC: '[20, 30, 40, 50]',
      optionD: '[10, 20, 30, 40]',
      correct: 'b',
      marks: '1',
      negative: '0',
      explanationMd: 'Python slicing includes start index 1 and excludes stop index 4.'
    },
    {
      examId,
      topic: 'Tuples',
      subtopic: 'Immutability',
      type: 'speak',
      bodyMd: 'Explain how a Python **tuple** is different from a **list** in 2–3 sentences.',
      prepSeconds: 10,
      speakSeconds: 60,
      keyPoints: [
        { text: 'Tuples are immutable and cannot be changed after creation', marks: 1 },
        { text: 'Lists are mutable and use square brackets', marks: 1 }
      ],
      marks: '2',
      negative: '0'
    },
    {
      examId,
      topic: 'Stacks',
      subtopic: 'LIFO',
      type: 'speak',
      bodyMd: 'Explain how a **Stack** data structure works and give one real-world example.',
      prepSeconds: 10,
      speakSeconds: 60,
      keyPoints: [
        { text: 'Last In First Out principle', marks: 1 },
        { text: 'push and pop operations', marks: 1 },
        { text: 'valid real-world example like undo or browser back button', marks: 1 }
      ],
      marks: '3',
      negative: '0'
    },
    {
      examId,
      topic: 'Tuples',
      subtopic: 'Properties',
      type: 'choose_explain',
      bodyMd: 'Pick the **FALSE** statement about a Python tuple and explain why it is wrong.',
      optionA: 'Tuples are ordered',
      optionB: 'Tuples allow duplicate values',
      optionC: 'Tuples are mutable',
      optionD: 'Tuples support indexing',
      correct: 'c',
      explainOn: 'c',
      prepSeconds: 10,
      speakSeconds: 60,
      keyPoints: [
        { text: 'Tuples are immutable', marks: 1 },
        { text: 'Elements cannot be modified after creation', marks: 1 }
      ],
      marks: '2',
      negative: '0',
      explanationMd: 'Tuples are immutable; lists are mutable.'
    },
    {
      examId,
      topic: 'Typing',
      subtopic: 'Accuracy',
      type: 'typing',
      bodyMd: 'Type the passage below accurately.',
      codeSnippet: 'Clean code is simple and direct. Clear names and small functions make programs easy to read, debug, and maintain.',
      codeLang: 'text',
      marks: '5',
      negative: '0',
      explanationMd: 'Scored server-side using WPM and character accuracy.'
    }
  ]);

  console.log('');
  console.log('✅ Live Speaking & Mixed Demo Exam ready!');
  console.log(`   Exam ID:  ${examId}`);
  console.log(`   Student:  ${rollNo} / ${rollNo}`);
  console.log(`   Admin:    ${adminUsername} / ${adminPassword}`);
  console.log('   Questions: 1 MCQ + 2 Speak + 1 Choose & Explain + 1 Typing');
  console.log('');
  process.exit(0);
}

main().catch(err => {
  console.error('Failed to seed speaking demo exam:', err);
  process.exit(1);
});
