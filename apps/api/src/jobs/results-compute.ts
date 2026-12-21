import { and, inArray, isNull, eq } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { computeAttemptResults } from '../modules/results/index.js';

export interface JobDefinition {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

export const job: JobDefinition = {
  name: 'results-compute',
  intervalMs: 10000,
  run: async () => {
    // Only compute attempts that are submitted/auto_submitted and do NOT yet have a result row.
    // Prevents hammering Postgres with thousands of redundant queries every 10s for past exams.
    const uncomputed = await db.select({ id: schema.attempts.id })
      .from(schema.attempts)
      .leftJoin(schema.results, eq(schema.attempts.id, schema.results.attemptId))
      .where(and(
        inArray(schema.attempts.status, ['submitted', 'auto_submitted']),
        isNull(schema.results.attemptId)
      ))
      .limit(100);

    for (const attempt of uncomputed) {
      try {
        await computeAttemptResults(attempt.id);
      } catch (err) {
        // Log and continue
      }
    }
  }
};

export default job;
