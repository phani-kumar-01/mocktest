import { z } from 'zod';

export const OptionKeySchema = z.enum(['a', 'b', 'c', 'd']);
export type OptionKey = z.infer<typeof OptionKeySchema>;

export const QuestionTypeSchema = z.enum(['mcq', 'speak', 'choose_explain', 'typing']);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const KeyPointSchema = z.object({
  text: z.string().min(1, 'Key point text is required'),
  marks: z.coerce.number().positive('Key point marks must be positive'),
  alternatives: z.array(z.string().min(1)).optional()
});
export type KeyPoint = z.infer<typeof KeyPointSchema>;

export const SpokenAnswerStatusSchema = z.enum(['pending', 'processing', 'review', 'final', 'failed']);
export type SpokenAnswerStatus = z.infer<typeof SpokenAnswerStatusSchema>;

export const MAX_TRANSCRIPT_LENGTH = 10_000;
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB
export const SPOKEN_UPLOAD_GRACE_MS = 30_000; // 30 seconds grace after deadline

const optionalOptionKey = z
  .string()
  .optional()
  .default('')
  .transform(v => v.trim().toLowerCase())
  .refine(v => v === '' || ['a', 'b', 'c', 'd'].includes(v), {
    message: 'Must be A, B, C, or D'
  });

export const ExcelQuestionRowSchema = z.object({
  topic: z.string().min(1, 'Topic is required'),
  subtopic: z.string().optional().default(''),
  question: z.string().min(1, 'Question body is required').max(4000, 'Question too long'),
  code: z.string().optional().default(''),
  code_lang: z.string().optional().default('python'),
  type: z.string().optional().default('mcq').transform(v => (v.trim().toLowerCase() || 'mcq')).pipe(QuestionTypeSchema),
  explain_on: optionalOptionKey,
  prep_seconds: z.coerce.number().int().min(0).optional().default(30),
  speak_seconds: z.coerce.number().int().positive().optional().default(120),
  key_points: z.array(KeyPointSchema).optional().default([]),
  option_a: z.string().max(1000).optional().default(''),
  option_b: z.string().max(1000).optional().default(''),
  option_c: z.string().max(1000).optional().default(''),
  option_d: z.string().max(1000).optional().default(''),
  correct: optionalOptionKey,
  marks: z.coerce.number().positive().optional().default(1),
  negative: z.coerce.number().min(0).optional().default(0),
  explanation: z.string().optional().default('')
}).superRefine((data, ctx) => {
  if (data.type === 'mcq' || data.type === 'choose_explain') {
    for (const field of ['option_a', 'option_b', 'option_c', 'option_d'] as const) {
      if (!data[field] || !data[field].trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${field} is required for ${data.type} questions`,
          path: [field]
        });
      }
    }
    const opts = [data.option_a, data.option_b, data.option_c, data.option_d].map(s => s.trim());
    if (opts.every(Boolean) && new Set(opts).size <= 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Options must not all be identical',
        path: ['option_a']
      });
    }
    if (!data.correct) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `correct is required for ${data.type} questions`,
        path: ['correct']
      });
    }
  }

  if (data.type === 'choose_explain' && !data.explain_on) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'explain_on (A, B, C, or D) is required for choose_explain questions',
      path: ['explain_on']
    });
  }

  if (data.type === 'speak' || data.type === 'choose_explain') {
    if (!data.key_points || data.key_points.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `key_points is required for ${data.type} questions (format: point:marks | point:marks)`,
        path: ['key_points']
      });
    }
  }
});

export type ExcelQuestionRow = z.infer<typeof ExcelQuestionRowSchema>;

export const CreateSubjectSchema = z.object({
  name: z.string().min(1, 'Subject name is required')
});
export type CreateSubjectInput = z.infer<typeof CreateSubjectSchema>;

export const QuestionFilterSchema = z.object({
  subjectId: z.string().uuid().optional(),
  topic: z.string().optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20)
});
export type QuestionFilterInput = z.infer<typeof QuestionFilterSchema>;
