import { eq, and, lt, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import {
  scoreTranscriptWithEmbedder,
  getDefaultEmbedder,
  EmbedderFn
} from '../modules/speaking/scorer.js';
import { judgeTranscriptWithLlm, isLlmJudgeEnabled } from '../modules/speaking/llm-judge.js';
import { KeyPoint } from '@elite/shared';

export interface JobDefinition {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

const STUCK_LOCK_MS = 10 * 60 * 1000; // 10 minutes
const MAX_TRIES = 3;

/**
 * Reset rows stuck in 'processing' for longer than thresholdMs (e.g. crash mid-score).
 */
export async function resetStuckSpokenRows(thresholdMs = STUCK_LOCK_MS): Promise<number> {
  const cutoff = new Date(Date.now() - thresholdMs);
  const rows = await db.update(schema.spokenAnswers)
    .set({
      status: 'pending',
      lockedAt: null
    })
    .where(and(
      eq(schema.spokenAnswers.status, 'processing'),
      lt(schema.spokenAnswers.lockedAt, cutoff)
    ))
    .returning({ id: schema.spokenAnswers.id });
  return rows.length;
}

/**
 * Check whether any exam is currently live. Scoring pauses while an exam is live.
 */
export async function isAnyExamLive(): Promise<boolean> {
  const live = await db.select({ id: schema.exams.id })
    .from(schema.exams)
    .where(eq(schema.exams.status, 'live'))
    .limit(1);
  return live.length > 0;
}

/**
 * Atomically claim ONE pending spoken_answers row (from an ended exam with scoringActive = true)
 * using FOR UPDATE SKIP LOCKED, score it, and transition to 'review' (or 'failed' after 3 tries).
 */
export async function processOnePendingSpokenRow(embedderOverride?: EmbedderFn): Promise<boolean> {
  if (await isAnyExamLive()) {
    return false;
  }

  const now = new Date();
  const claimed = await db.transaction(async (tx) => {
    const candidates = await tx.select({
      id: schema.spokenAnswers.id,
      attemptId: schema.spokenAnswers.attemptId,
      questionId: schema.spokenAnswers.questionId,
      transcript: schema.spokenAnswers.transcript,
      sttError: schema.spokenAnswers.sttError,
      tries: schema.spokenAnswers.tries
    })
      .from(schema.spokenAnswers)
      .innerJoin(schema.attempts, eq(schema.spokenAnswers.attemptId, schema.attempts.id))
      .innerJoin(schema.exams, eq(schema.attempts.examId, schema.exams.id))
      .where(and(
        eq(schema.spokenAnswers.status, 'pending'),
        eq(schema.exams.status, 'ended'),
        eq(schema.exams.scoringActive, true)
      ))
      .limit(1)
      .for('update', { skipLocked: true });

    if (candidates.length === 0) return null;
    const item = candidates[0];

    const [locked] = await tx.update(schema.spokenAnswers)
      .set({
        status: 'processing',
        lockedAt: now,
        tries: sql`${schema.spokenAnswers.tries} + 1`
      })
      .where(and(
        eq(schema.spokenAnswers.id, item.id),
        eq(schema.spokenAnswers.status, 'pending')
      ))
      .returning();

    return locked || null;
  });

  if (!claimed) return false;

  try {
    const [question] = await db.select({
      bodyMd: schema.examQuestions.bodyMd,
      keyPoints: schema.examQuestions.keyPoints,
      marks: schema.examQuestions.marks
    })
      .from(schema.examQuestions)
      .where(eq(schema.examQuestions.id, claimed.questionId))
      .limit(1);

    const keyPoints = (Array.isArray(question?.keyPoints) ? question.keyPoints : []) as KeyPoint[];
    const embedder = embedderOverride || await getDefaultEmbedder();

    const scored = await scoreTranscriptWithEmbedder({
      transcript: claimed.transcript || '',
      keyPoints,
      sttError: claimed.sttError,
      questionId: claimed.questionId,
      embedder
    });

    // Optional Pass 2 LLM Judge on flagged/borderline/opposite-meaning answers.
    // Explicitly opt-in via LLM_JUDGE_AUTO_PASS2=true so MiniLM runs 100% locally by default
    // and never silently drains OpenRouter free-tier quota during background scoring.
    let finalFlags = [...scored.flags];
    let finalSuggested = scored.suggestedScore;
    let llmVerdict: Awaited<ReturnType<typeof judgeTranscriptWithLlm>> = null;
    const autoPass2Enabled = process.env.LLM_JUDGE_AUTO_PASS2 === 'true';

    if (autoPass2Enabled && !embedderOverride && isLlmJudgeEnabled() && scored.flags.length > 0 && (claimed.transcript || '').trim()) {
      const rawVerdict = await judgeTranscriptWithLlm({
        questionBody: question?.bodyMd,
        transcript: claimed.transcript || '',
        keyPoints
      });
      if (rawVerdict) {
        const maxMarks = Math.max(0, Number(question?.marks || 1));
        const clamped = Number(Math.max(0, Math.min(maxMarks, rawVerdict.suggestedScore)).toFixed(2));
        llmVerdict = { ...rawVerdict, suggestedScore: clamped };
        if (llmVerdict.contradiction && !finalFlags.includes('contradiction')) {
          finalFlags.push('contradiction');
        }
        if (maxMarks > 0 && scored.suggestedScore != null && Math.abs(clamped - scored.suggestedScore) > maxMarks * 0.25 && !finalFlags.includes('llm_minilm_mismatch')) {
          finalFlags.push('llm_minilm_mismatch');
        }
        if (!finalFlags.includes('llm_judged')) {
          finalFlags.push('llm_judged');
        }
        finalSuggested = clamped;
      }
    }

    await db.update(schema.spokenAnswers)
      .set({
        status: 'review',
        lockedAt: null,
        pointResults: {
          points: scored.pointResults,
          flags: finalFlags,
          wordCount: scored.wordCount,
          minilmScore: scored.suggestedScore,
          llmVerdict
        },
        suggestedScore: finalSuggested != null ? String(finalSuggested) : null
      })
      .where(eq(schema.spokenAnswers.id, claimed.id));

    return true;
  } catch (err: any) {
    const currentTries = claimed.tries || 1;
    const nextStatus = currentTries >= MAX_TRIES ? 'failed' : 'pending';
    await db.update(schema.spokenAnswers)
      .set({
        status: nextStatus,
        lockedAt: null,
        pointResults: {
          error: err?.message || String(err),
          flags: ['scorer_error']
        }
      })
      .where(eq(schema.spokenAnswers.id, claimed.id));

    return true;
  }
}

export const job: JobDefinition = {
  name: 'speaking-scorer',
  intervalMs: 10000,
  run: async () => {
    await resetStuckSpokenRows(STUCK_LOCK_MS);
    if (await isAnyExamLive()) return;

    // Drain pending rows back-to-back instead of waiting 10s between each row.
    // Stops immediately if any exam goes live or after maxPerTick rows.
    const maxPerTick = 500;
    for (let i = 0; i < maxPerTick; i++) {
      if (await isAnyExamLive()) break;
      const didWork = await processOnePendingSpokenRow();
      if (!didWork) break;
    }
  }
};

export default job;
