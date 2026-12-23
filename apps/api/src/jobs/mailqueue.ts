import { eq, and, sql } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { sendEmail, buildReportEmailHtml } from '../modules/mail/index.js';
import { generateStudentReportPdf } from '../modules/mail/pdf.js';
import { getStudentAnalysis } from '../modules/results/index.js';

export interface JobDefinition {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
}

export const job: JobDefinition = {
  name: 'mailqueue',
  intervalMs: 5000,
  run: async () => {
    // Reclaim stuck 'sending' rows older than 5 minutes (e.g., after worker crash)
    await db.update(schema.mailQueue)
      .set({ status: 'pending' })
      .where(sql`${schema.mailQueue.status} = 'sending' AND ${schema.mailQueue.createdAt} < now() - interval '5 minutes'`);

    // Atomically claim up to 5 pending emails with FOR UPDATE SKIP LOCKED
    const claimedItems = await db.transaction(async (tx) => {
      const candidates = await tx.select()
        .from(schema.mailQueue)
        .where(eq(schema.mailQueue.status, 'pending'))
        .limit(5)
        .for('update', { skipLocked: true });

      if (candidates.length === 0) return [];

      const claimed = [];
      for (const item of candidates) {
        const [updated] = await tx.update(schema.mailQueue)
          .set({ status: 'sending' })
          .where(sql`${schema.mailQueue.id} = ${item.id} AND ${schema.mailQueue.status} = 'pending'`)
          .returning();
        if (updated) claimed.push(updated);
      }
      return claimed;
    });

    if (claimedItems.length === 0) return;

    // Send claimed batch in parallel (up to 5x faster than sequential)
    await Promise.allSettled(claimedItems.map(async (item) => {
      try {
        // Defense in depth: never email a student whose result is still pending_review
        const [resRow] = await db.select({ status: schema.results.status })
          .from(schema.results)
          .where(and(
            eq(schema.results.examId, item.examId),
            eq(schema.results.studentId, item.studentId)
          ))
          .limit(1);

        if (resRow?.status === 'pending_review') {
          await db.update(schema.mailQueue)
            .set({ status: 'failed', lastError: 'Skipped: result is pending teacher review' })
            .where(eq(schema.mailQueue.id, item.id));
          return;
        }

        const [pdfBuffer, analysis] = await Promise.all([
          generateStudentReportPdf(item.examId, item.studentId),
          getStudentAnalysis(item.examId, item.studentId).catch(() => null)
        ]);

        const emailContent = buildReportEmailHtml({
          studentName: analysis?.studentName || 'Student',
          rollNo: analysis?.rollNo || '',
          examTitle: analysis?.examTitle || item.subject,
          total: analysis?.total,
          passed: analysis?.passed,
          gradeLabel: analysis?.gradeLabel,
          correctCount: analysis?.correctCount,
          wrongCount: analysis?.wrongCount,
          unansweredCount: analysis?.unansweredCount
        });

        await sendEmail({
          to: item.toEmail,
          subject: item.subject,
          text: emailContent.text,
          html: emailContent.html,
          attachments: [
            {
              filename: analysis?.rollNo
                ? `Exam_Performance_Report_${analysis.rollNo}.pdf`
                : 'Exam_Performance_Report.pdf',
              content: pdfBuffer,
              contentType: 'application/pdf'
            }
          ]
        });

        // Mark sent
        await db.update(schema.mailQueue)
          .set({
            status: 'sent',
            sentAt: new Date()
          })
          .where(eq(schema.mailQueue.id, item.id));

      } catch (err: any) {
        const nextTries = (item.tries || 0) + 1;
        const nextStatus = nextTries >= 3 ? 'failed' : 'pending';

        await db.update(schema.mailQueue)
          .set({
            status: nextStatus,
            tries: nextTries,
            lastError: err.message || String(err)
          })
          .where(eq(schema.mailQueue.id, item.id));
      }
    }));
  }
};

export default job;
