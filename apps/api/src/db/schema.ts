import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  numeric,
  bigint,
  jsonb,
  primaryKey,
  unique,
  bigserial,
  index
} from 'drizzle-orm/pg-core';

export const admins = pgTable('admins', {
  id: uuid('id').defaultRandom().primaryKey(),
  username: text('username').unique().notNull(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
});

export const students = pgTable('students', {
  id: uuid('id').defaultRandom().primaryKey(),
  rollNo: text('roll_no').unique().notNull(),
  name: text('name').notNull(),
  email: text('email'),
  batch: text('batch'),
  passwordHash: text('password_hash').notNull(),
  mustChangePassword: boolean('must_change_password').default(false),
  active: boolean('active').default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
});

export const sessions = pgTable('sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userType: text('user_type').notNull(), // 'student' | 'admin'
  userId: uuid('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revoked: boolean('revoked').default(false)
}, (table) => ({
  userTypeUserIdx: index('sessions_user_type_user_id_idx').on(table.userType, table.userId)
}));

export const exams = pgTable('exams', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  subject: text('subject'),
  status: text('status').notNull().default('draft'), // 'draft'|'scheduled'|'live'|'ended'
  scheduledStart: timestamp('scheduled_start', { withTimezone: true }),
  autoStart: boolean('auto_start').default(false),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationMinutes: integer('duration_minutes').notNull().default(60),
  extraMinutes: integer('extra_minutes').notNull().default(0),
  joinPolicy: text('join_policy').notNull().default('FIXED_END'), // 'FIXED_END'|'FULL_DURATION'
  lateJoinCutoffMinutes: integer('late_join_cutoff_minutes'),
  hardCloseAt: timestamp('hard_close_at', { withTimezone: true }),
  questionsPerStudent: integer('questions_per_student').notNull().default(0), // 0 = all questions in exam
  shuffleQuestions: boolean('shuffle_questions').default(true),
  shuffleOptions: boolean('shuffle_options').default(true),
  negativeMarking: boolean('negative_marking').default(false),
  batchFilter: text('batch_filter'),
  assignmentMarks: numeric('assignment_marks').default('0'),
  assignmentMax: numeric('assignment_max').default('0'),
  examMax: numeric('exam_max').default('100'),
  passTotal: numeric('pass_total').default('40'),
  passAssignmentMin: numeric('pass_assignment_min').default('0'),
  passExamMin: numeric('pass_exam_min').default('40'),
  strongThreshold: numeric('strong_threshold').default('70'),
  weakThreshold: numeric('weak_threshold').default('50'),
  gradeTiers: jsonb('grade_tiers').default([
    { min: 90, label: 'Distinction' },
    { min: 75, label: 'First Class' },
    { min: 60, label: 'Merit' },
    { min: 40, label: 'Pass' }
  ]),
  resultsPublished: boolean('results_published').default(false),
  scoringActive: boolean('scoring_active').default(false),
  requireSafeBrowser: boolean('require_safe_browser').default(true),
  sourceFilename: text('source_filename'),
  parentExamId: uuid('parent_exam_id'),
  instanceNumber: integer('instance_number').default(1),
  createdBy: uuid('created_by').references(() => admins.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
});

export const examQuestions = pgTable('exam_questions', {
  id: uuid('id').defaultRandom().primaryKey(),
  examId: uuid('exam_id').references(() => exams.id, { onDelete: 'cascade' }).notNull(),
  topic: text('topic').notNull().default('General'),
  subtopic: text('subtopic'),
  groupId: text('group_id'),
  paragraph: text('paragraph'),
  concept: text('concept'),
  setName: text('set_name'),
  bodyMd: text('body_md').notNull(),
  codeSnippet: text('code_snippet'),
  codeLang: text('code_lang').default('python'),
  type: text('type').notNull().default('mcq'), // 'mcq'|'speak'|'choose_explain'
  explainOn: text('explain_on'), // 'a'|'b'|'c'|'d'|null
  prepSeconds: integer('prep_seconds').default(30),
  speakSeconds: integer('speak_seconds').default(120),
  keyPoints: jsonb('key_points'), // [{ text: string, marks: number }]
  optionA: text('option_a'),
  optionB: text('option_b'),
  optionC: text('option_c'),
  optionD: text('option_d'),
  correct: text('correct'), // 'a'|'b'|'c'|'d'|null
  marks: numeric('marks').default('1'),
  negative: numeric('negative').default('0'),
  explanationMd: text('explanation_md'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow()
}, (table) => ({
  examIdx: index('exam_questions_exam_id_idx').on(table.examId),
  examTopicIdx: index('exam_questions_exam_topic_idx').on(table.examId, table.topic),
  groupIdx: index('exam_questions_group_idx').on(table.groupId)
}));

export const attempts = pgTable('attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  examId: uuid('exam_id').notNull().references(() => exams.id, { onDelete: 'cascade' }),
  studentId: uuid('student_id').notNull().references(() => students.id),
  status: text('status').notNull().default('in_progress'), // 'in_progress'|'submitted'|'auto_submitted'
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }).notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  seed: bigint('seed', { mode: 'number' }).notNull(),
  questionOrder: jsonb('question_order').notNull(), // [{ qid: string, options: string[] }]
  tabSwitches: integer('tab_switches').default(0),
  securityViolations: integer('security_violations').default(0),
  isSafeBrowser: boolean('is_safe_browser').default(true),
  clientMeta: jsonb('client_meta')
}, (table) => ({
  examStudentUnique: unique().on(table.examId, table.studentId),
  examStatusIdx: index('attempts_exam_status_idx').on(table.examId, table.status)
}));

export const answers = pgTable('answers', {
  attemptId: uuid('attempt_id').references(() => attempts.id, { onDelete: 'cascade' }).notNull(),
  questionId: uuid('question_id').references(() => examQuestions.id, { onDelete: 'cascade' }).notNull(),
  chosen: text('chosen'), // 'a'|'b'|'c'|'d'|null
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow()
}, (table) => ({
  pk: primaryKey({ columns: [table.attemptId, table.questionId] })
}));

export const spokenAnswers = pgTable('spoken_answers', {
  id: uuid('id').defaultRandom().primaryKey(),
  attemptId: uuid('attempt_id').notNull().references(() => attempts.id, { onDelete: 'cascade' }),
  questionId: uuid('question_id').notNull().references(() => examQuestions.id, { onDelete: 'cascade' }),
  transcript: text('transcript').default(''),
  originalTranscript: text('original_transcript'),
  editedTranscript: text('edited_transcript'),
  audioKey: text('audio_key'),
  durationMs: integer('duration_ms'),
  sttError: text('stt_error'),
  status: text('status').notNull().default('pending'), // 'pending'|'processing'|'review'|'final'|'failed'
  tries: integer('tries').notNull().default(0),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  pointResults: jsonb('point_results'),
  suggestedScore: numeric('suggested_score'),
  finalScore: numeric('final_score'),
  reviewedBy: text('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  teacherNote: text('teacher_note'),
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow()
}, (table) => ({
  attemptQuestionUnique: unique().on(table.attemptId, table.questionId),
  statusIdx: index('spoken_answers_status_idx').on(table.status),
  attemptIdx: index('spoken_answers_attempt_id_idx').on(table.attemptId)
}));

export const results = pgTable('results', {
  attemptId: uuid('attempt_id').primaryKey().references(() => attempts.id, { onDelete: 'cascade' }),
  examId: uuid('exam_id').notNull().references(() => exams.id, { onDelete: 'cascade' }),
  studentId: uuid('student_id').notNull().references(() => students.id),
  correctCount: integer('correct_count'),
  wrongCount: integer('wrong_count'),
  unansweredCount: integer('unanswered_count'),
  rawScore: numeric('raw_score'),
  maxRaw: numeric('max_raw'),
  examScaled: numeric('exam_scaled'),
  assignmentMarks: numeric('assignment_marks'),
  total: numeric('total'),
  passed: boolean('passed'),
  gradeLabel: text('grade_label'),
  status: text('status').notNull().default('final'), // 'pending_review'|'final'
  computedAt: timestamp('computed_at', { withTimezone: true }).defaultNow()
});

export const topicScores = pgTable('topic_scores', {
  attemptId: uuid('attempt_id').references(() => attempts.id, { onDelete: 'cascade' }).notNull(),
  topic: text('topic').notNull(),
  subtopic: text('subtopic').notNull().default(''),
  correct: integer('correct'),
  total: integer('total'),
  pct: numeric('pct'),
  level: text('level'), // 'strong'|'average'|'weak'
}, (table) => ({
  pk: primaryKey({ columns: [table.attemptId, table.topic, table.subtopic] })
}));

export const mailQueue = pgTable('mail_queue', {
  id: uuid('id').defaultRandom().primaryKey(),
  examId: uuid('exam_id').notNull().references(() => exams.id, { onDelete: 'cascade' }),
  studentId: uuid('student_id').notNull().references(() => students.id),
  toEmail: text('to_email').notNull(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('pending'), // 'pending'|'sending'|'sent'|'failed'
  tries: integer('tries').default(0),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true })
}, (table) => ({
  examStudentUnique: unique().on(table.examId, table.studentId)
}));

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  actor: text('actor'),
  action: text('action'),
  details: jsonb('details'),
  at: timestamp('at', { withTimezone: true }).defaultNow()
});

export const typingAnswers = pgTable('typing_answers', {
  id: uuid('id').defaultRandom().primaryKey(),
  attemptId: uuid('attempt_id').notNull().references(() => attempts.id, { onDelete: 'cascade' }),
  questionId: uuid('question_id').notNull().references(() => examQuestions.id, { onDelete: 'cascade' }),
  typedText: text('typed_text').notNull().default(''),
  durationMs: integer('duration_ms').notNull().default(0),
  backspaceCount: integer('backspace_count').notNull().default(0),
  wpm: numeric('wpm').notNull().default('0'),
  accuracyPct: numeric('accuracy_pct').notNull().default('0'),
  mistakes: jsonb('mistakes').default([]),
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow()
}, (table) => ({
  attemptQuestionUnique: unique().on(table.attemptId, table.questionId),
  attemptIdx: index('typing_answers_attempt_id_idx').on(table.attemptId)
}));
