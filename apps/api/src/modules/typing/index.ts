import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { SaveTypingAnswerSchema } from '@elite/shared';
import { scoreTypingAttempt } from './scorer.js';

const typingRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requireRole('student'));

  // PUT /api/student/attempts/:id/typing/:qid
  fastify.put('/student/attempts/:id/typing/:qid', async (request, reply) => {
    const { id, qid } = request.params as { id: string; qid: string };
    const student = request.sessionUser!;
    const now = new Date();
    const body = SaveTypingAnswerSchema.parse(request.body);

    const [attempt] = await db.select()
      .from(schema.attempts)
      .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!attempt) throw new AppError(404, 'NOT_FOUND', 'Attempt not found');
    if (attempt.status !== 'in_progress') {
      throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
    }

    const qOrder = (attempt.questionOrder as { qid: string }[]) || [];
    if (!qOrder.some(item => item.qid === qid)) {
      throw new AppError(403, 'INVALID_QUESTION', 'Question is not assigned to this attempt');
    }

    const [question] = await db.select({
      bodyMd: schema.examQuestions.bodyMd,
      codeSnippet: schema.examQuestions.codeSnippet
    })
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.id, qid))
      .limit(1);

    if (!question) throw new AppError(404, 'NOT_FOUND', 'Question not found');

    const referenceText = (question.codeSnippet || question.bodyMd || '').trim();
    const scored = scoreTypingAttempt({
      referenceText,
      typedText: body.typedText,
      durationMs: body.durationMs
    });

    await db.insert(schema.typingAnswers)
      .values({
        attemptId: id,
        questionId: qid,
        typedText: body.typedText,
        durationMs: body.durationMs,
        backspaceCount: body.backspaceCount,
        wpm: String(scored.wpm),
        accuracyPct: String(scored.accuracyPct),
        mistakes: scored.mistakes,
        savedAt: now
      })
      .onConflictDoUpdate({
        target: [schema.typingAnswers.attemptId, schema.typingAnswers.questionId],
        set: {
          typedText: body.typedText,
          durationMs: body.durationMs,
          backspaceCount: body.backspaceCount,
          wpm: String(scored.wpm),
          accuracyPct: String(scored.accuracyPct),
          mistakes: scored.mistakes,
          savedAt: now
        }
      });

    return reply.send({
      saved: true,
      wpm: scored.wpm,
      accuracyPct: scored.accuracyPct,
      mistakeCount: scored.mistakes.length
    });
  });
};

export const autoPrefix = '/api';
export default typingRoutes;
