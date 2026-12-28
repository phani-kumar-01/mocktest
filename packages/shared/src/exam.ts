import { z } from 'zod';
import { OptionKeySchema } from './question.js';

export const JoinPolicySchema = z.enum(['FIXED_END', 'FULL_DURATION']);
export type JoinPolicy = z.infer<typeof JoinPolicySchema>;

export const ExamStatusSchema = z.enum(['draft', 'scheduled', 'live', 'ended']);
export type ExamStatus = z.infer<typeof ExamStatusSchema>;

export const AttemptStatusSchema = z.enum(['in_progress', 'submitted', 'auto_submitted']);
export type AttemptStatus = z.infer<typeof AttemptStatusSchema>;

export const GradeTierSchema = z.object({
  min: z.number(),
  label: z.string()
});
export type GradeTier = z.infer<typeof GradeTierSchema>;

export const CreateExamSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  subject: z.string().optional().nullable(),
  scheduledStart: z.string().datetime().optional().nullable(),
  autoStart: z.boolean().optional().default(false),
  durationMinutes: z.number().int().positive('Duration must be positive').default(60),
  joinPolicy: JoinPolicySchema.default('FIXED_END'),
  lateJoinCutoffMinutes: z.number().int().min(0).optional().nullable(),
  hardCloseAt: z.string().datetime().optional().nullable(),
  questionsPerStudent: z.number().int().min(0).default(0), // 0 = all questions in exam
  shuffleQuestions: z.boolean().default(true),
  shuffleOptions: z.boolean().default(true),
  negativeMarking: z.boolean().default(false),
  batchFilter: z.string().optional().nullable(),
  assignmentMarks: z.number().min(0).default(0),
  assignmentMax: z.number().min(0).default(0),
  examMax: z.number().positive().default(100),
  passTotal: z.number().min(0).default(40),
  passAssignmentMin: z.number().min(0).default(0),
  passExamMin: z.number().min(0).default(40),
  strongThreshold: z.number().min(0).max(100).default(70),
  weakThreshold: z.number().min(0).max(100).default(50),
  gradeTiers: z.array(GradeTierSchema).optional(),
  requireSafeBrowser: z.boolean().default(true).optional(),
  parentExamId: z.string().uuid().optional().nullable(),
  instanceNumber: z.number().int().positive().optional().default(1)
});
export type CreateExamInput = z.infer<typeof CreateExamSchema>;

export const UpdateExamSchema = CreateExamSchema.partial();
export type UpdateExamInput = z.infer<typeof UpdateExamSchema>;

export const RestartExamSchema = z.object({
  mode: z.enum(['separate', 'merge']),
  title: z.string().optional()
});
export type RestartExamInput = z.infer<typeof RestartExamSchema>;

export const SecurityEventSchema = z.object({
  eventType: z.enum(['fullscreen_exit', 'tab_switch', 'window_blur', 'devtools_opened', 'shortcut_blocked', 'clipboard_attempt']),
  details: z.string().optional()
});
export type SecurityEventInput = z.infer<typeof SecurityEventSchema>;

export const ExtendExamSchema = z.object({
  minutes: z.number().int().positive('Minutes to extend must be positive')
});
export type ExtendExamInput = z.infer<typeof ExtendExamSchema>;

export const StudentHomeResponseSchema = z.object({
  state: z.enum(['idle', 'live', 'submitted']),
  exam: z.object({
    id: z.string(),
    title: z.string(),
    durationMinutes: z.number(),
    canEnter: z.boolean(),
    reason: z.string().optional(),
    remainingSeconds: z.number().optional(),
    hasSpeaking: z.boolean().optional()
  }).optional(),
  attemptId: z.string().optional(),
  alreadySubmitted: z.boolean().optional()
});
export type StudentHomeResponse = z.infer<typeof StudentHomeResponseSchema>;

export interface StudentQuestionItem {
  index: number;
  qid: string;
  type?: 'mcq' | 'speak' | 'choose_explain' | 'typing';
  explainOn?: string | null;
  prepSeconds?: number;
  speakSeconds?: number;
  groupId?: string | null;
  paragraph?: string | null;
  concept?: string | null;
  bodyMd: string;
  codeSnippet?: string | null;
  codeLang?: string | null;
  options: { key: string; text: string }[];
}

export interface StudentSpokenAnswerItem {
  transcript: string;
  audioKey?: string | null;
  durationMs?: number | null;
  sttError?: string | null;
  savedAt?: string;
}

export interface StudentAttemptResponse {
  serverTime: string;
  deadlineAt: string;
  remainingSeconds: number;
  status: AttemptStatus;
  questions: StudentQuestionItem[];
  answers: Record<string, string | null>;
  spokenAnswers?: Record<string, StudentSpokenAnswerItem>;
  hasSpeaking?: boolean;
  tabSwitches?: number;
  securityViolations?: number;
  requireSafeBrowser?: boolean;
}

export const SaveAnswerSchema = z.object({
  chosen: OptionKeySchema.nullable()
});
export type SaveAnswerInput = z.infer<typeof SaveAnswerSchema>;

export const BatchSaveAnswersSchema = z.object({
  answers: z.array(z.object({
    qid: z.string().uuid(),
    chosen: OptionKeySchema.nullable()
  })).min(1).max(200)
});
export type BatchSaveAnswersInput = z.infer<typeof BatchSaveAnswersSchema>;

export const SaveTypingAnswerSchema = z.object({
  typedText: z.string().max(10_000),
  durationMs: z.number().int().min(0).max(3_600_000),
  backspaceCount: z.number().int().min(0).max(50_000).optional().default(0)
});
export type SaveTypingAnswerInput = z.infer<typeof SaveTypingAnswerSchema>;
