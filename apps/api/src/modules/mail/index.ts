import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { eq, and, sql, desc, inArray } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { generateStudentReportPdf, generateClassReportPdf } from './pdf.js';
import { getStudentAnalysis } from '../results/index.js';
import { job as mailQueueJob } from '../../jobs/mailqueue.js';
import { MailStatusResponse } from '@elite/shared';

const escapeHtml = (s: string) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function triggerLocalMailDispatch(log?: { warn: (obj: any, msg: string) => void }) {
  // Service 1 sends mail directly over Brevo HTTPS API (no need to wake Service 2 for MCQ emails)
  const drain = async () => {
    for (let i = 0; i < 20; i++) {
      await mailQueueJob.run();
      const [pending] = await db.select({ count: sql<number>`count(*)::int` })
        .from(schema.mailQueue)
        .where(eq(schema.mailQueue.status, 'pending'));
      if (Number(pending?.count || 0) === 0) break;
    }
  };
  drain().catch(err => log?.warn({ err }, 'Local mail dispatch error'));
}

export function buildReportEmailHtml(params: {
  studentName: string;
  rollNo: string;
  examTitle: string;
  total?: number;
  passed?: boolean;
  gradeLabel?: string;
  correctCount?: number;
  wrongCount?: number;
  unansweredCount?: number;
}): { text: string; html: string } {
  const safeName = escapeHtml(params.studentName);
  const safeRoll = escapeHtml(params.rollNo);
  const safeExam = escapeHtml(params.examTitle);
  const hasStats = typeof params.total === 'number';
  const statusColor = params.passed ? '#047857' : '#943a3a';
  const statusBg = params.passed ? '#ecfdf5' : '#fdf2f2';
  const statusText = params.passed ? (params.gradeLabel || 'Passed') : 'Not Passed';

  const summaryBlock = hasStats
    ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #f3d1d1;border-radius:8px;overflow:hidden;border-collapse:separate;">
        <tr>
          <td style="padding:16px 20px;background:#fcfafa;border-bottom:1px solid #f3d1d1;">
            <span style="font-size:11px;font-weight:700;letter-spacing:0.06em;color:#6b6262;text-transform:uppercase;">Score Summary</span>
          </td>
        </tr>
        <tr>
          <td style="padding:16px 20px;background:#ffffff;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="padding-right:16px;vertical-align:top;">
                  <div style="font-size:11px;color:#6b6262;text-transform:uppercase;font-weight:600;margin-bottom:4px;">Final Score</div>
                  <div style="font-size:24px;font-weight:700;color:#2a2424;">${params.total!.toFixed(1)}%</div>
                </td>
                <td style="padding-right:16px;vertical-align:top;">
                  <div style="font-size:11px;color:#6b6262;text-transform:uppercase;font-weight:600;margin-bottom:6px;">Result</div>
                  <span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${statusBg};color:${statusColor};font-size:12px;font-weight:700;">${escapeHtml(statusText)}</span>
                </td>
                <td style="vertical-align:top;font-size:13px;line-height:1.7;color:#2a2424;">
                  <div><strong style="color:#047857;">${params.correctCount ?? 0}</strong> Correct</div>
                  <div><strong style="color:#943a3a;">${params.wrongCount ?? 0}</strong> Incorrect</div>
                  <div><strong style="color:#b45309;">${params.unansweredCount ?? 0}</strong> Unattempted</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>`
    : '';

  const text = [
    `Dear ${params.studentName} (${params.rollNo}),`,
    '',
    `Your performance report for "${params.examTitle}" is attached as a PDF.`,
    hasStats ? `Score: ${params.total!.toFixed(1)}% | Result: ${statusText} | Correct: ${params.correctCount ?? 0}, Incorrect: ${params.wrongCount ?? 0}, Unattempted: ${params.unansweredCount ?? 0}` : '',
    '',
    'The attached PDF includes your full topic breakdown, focus areas for revision, and every missed or unanswered question with the correct answer.',
    '',
    'Best regards,',
    'Elite Mock Test Team'
  ].filter(Boolean).join('\n');

  const html = `
<!DOCTYPE html>
<html>
  <body style="margin:0;padding:24px;background:#fcfafa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2a2424;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #f3d1d1;border-radius:12px;overflow:hidden;">
      <tr>
        <td style="background:#b44c4c;padding:22px 28px;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;color:#f9e1e1;text-transform:uppercase;margin-bottom:6px;">Elite Mock Test &bull; Result Report</div>
          <div style="font-size:19px;font-weight:700;color:#ffffff;line-height:1.3;">${safeExam}</div>
        </td>
      </tr>
      <tr>
        <td style="padding:28px;font-size:14px;line-height:1.65;color:#2a2424;">
          <p style="margin:0 0 14px 0;">Dear <strong>${safeName}</strong>,</p>
          <p style="margin:0 0 14px 0;">
            Your official mock exam performance report for Roll No. <strong>${safeRoll}</strong> is ready and attached to this email as a PDF.
          </p>
          ${summaryBlock}
          <p style="margin:16px 0 0 0;color:#524a4a;">
            Open the attached PDF to review your complete topic-by-topic accuracy, key areas for revision, and all missed or unanswered questions with their correct answers.
          </p>
          <p style="margin:24px 0 0 0;">
            Best regards,<br />
            <strong style="color:#b44c4c;">Elite Mock Test Team</strong>
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 28px;background:#fcfafa;border-top:1px solid #f3d1d1;font-size:11px;color:#6b6262;text-align:center;">
          This is an automated report from Elite Mock Test. Please do not reply to this email.
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

  return { text, html };
}

export function createMailerTransport() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, '')
      }
    });
  }

  const host = process.env.SMTP_HOST || 'smtp-relay.brevo.com';
  const port = parseInt(process.env.SMTP_PORT || '587', 10);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS ? process.env.SMTP_PASS.replace(/\s+/g, '') : undefined;

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user && pass ? { user, pass } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000
  });
}

export async function sendEmail(options: {
  to: string;
  subject: string;
  text?: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType?: string }[];
}): Promise<{ id?: string }> {
  // 1. If Brevo REST API Key is configured (starts with xkeysib- or in BREVO_API_KEY)
  // Uses HTTPS port 443 — NEVER blocked by Render or other cloud providers
  const brevoApiKey = process.env.BREVO_API_KEY || (process.env.SMTP_PASS?.startsWith('xkeysib-') ? process.env.SMTP_PASS : undefined);
  if (brevoApiKey) {
    try {
      const fromStr = process.env.MAIL_FROM || 'elite@sasi.ac.in';
      const match = fromStr.match(/(?:"?([^"]*)"?\s)?(?:<?(.+@[^>]+)>?)/);
      const senderName = match ? (match[1] || 'Elite Mock Test') : 'Elite Mock Test';
      const senderEmail = match ? (match[2] || 'elite@sasi.ac.in') : 'elite@sasi.ac.in';

      const payload: any = {
        sender: { name: senderName, email: senderEmail },
        to: [{ email: options.to }],
        subject: options.subject,
        htmlContent: options.html,
        textContent: options.text
      };

      if (options.attachments && options.attachments.length > 0) {
        payload.attachment = options.attachments.map(a => ({
          name: a.filename,
          content: a.content.toString('base64')
        }));
      }

      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'api-key': brevoApiKey,
          'content-type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Brevo HTTP API (${res.status}): ${errText}`);
      }

      const data: any = await res.json();
      return { id: data?.messageId };
    } catch (err: any) {
      console.error('Brevo REST API failed:', err.message);
      // Surface the real Brevo HTTPS API error instead of masking it behind a blocked SMTP 587 timeout
      throw err;
    }
  }

  // 2. If Gmail App credentials provided, prioritize Gmail
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    try {
      const transporter = createMailerTransport();
      const from = process.env.MAIL_FROM || process.env.GMAIL_USER;
      const info = await transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
        attachments: options.attachments?.map(a => ({
          filename: a.filename,
          content: a.content,
          contentType: a.contentType
        }))
      });
      return { id: info.messageId };
    } catch (err: any) {
      console.warn('Gmail SMTP failed:', err.message);
      if (!process.env.RESEND_API_KEY) throw err;
    }
  }

  // 3. If Brevo / Custom SMTP credentials provided, try SMTP with timeout protection
  if (process.env.SMTP_USER && process.env.SMTP_PASS && !process.env.SMTP_PASS.startsWith('xkeysib-')) {
    try {
      const transporter = createMailerTransport();
      const from = process.env.MAIL_FROM || 'elite@sasi.ac.in';
      const info = await transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
        attachments: options.attachments?.map(a => ({
          filename: a.filename,
          content: a.content,
          contentType: a.contentType
        }))
      });
      return { id: info.messageId };
    } catch (smtpErr: any) {
      console.warn(`SMTP delivery failed: ${smtpErr.message}`);
      // Fallback to Resend HTTP API if available
      if (process.env.RESEND_API_KEY) {
        console.log('Falling back to Resend HTTP API...');
      } else {
        const isTimeout = smtpErr.code === 'ETIMEDOUT' || smtpErr.message?.includes('timeout') || smtpErr.code === 'ECONNREFUSED';
        if (isTimeout) {
          const smtpPort = process.env.SMTP_PORT || '587';
          throw new Error(`SMTP connection timed out on port ${smtpPort}. (Note: Render and other cloud hosts block outbound SMTP ports 25, 465, and 587 on free tiers; use Brevo API Key (xkeysib-) or Resend via HTTPS port 443). Details: ${smtpErr.message}`);
        }
        if (smtpErr.message?.includes('525') || smtpErr.message?.includes('Unauthorized IP')) {
          throw new Error(`Brevo rejected server IP. In Brevo Dashboard: Go to Settings -> Security -> Authorized IPs and toggle off "Blocking unauthorized IP addresses", or use a Brevo API Key (xkeysib-). Details: ${smtpErr.message}`);
        }
        throw smtpErr;
      }
    }
  }

  // 4. If Resend is configured, use Resend (HTTPS port 443 — works on Render)
  if (process.env.RESEND_API_KEY) {
    const from = process.env.RESEND_FROM || process.env.MAIL_FROM || 'onboarding@resend.dev';
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({
      from,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      attachments: options.attachments?.map(a => ({
        filename: a.filename,
        content: a.content
      }))
    });

    if (error) {
      throw new Error(`Resend Error: ${error.message} (${error.name})`);
    }

    return { id: data?.id };
  }

  // 5. Fallback to default localhost SMTP
  const transporter = createMailerTransport();
  const from = process.env.MAIL_FROM || 'no-reply@elite-mock-test.edu';
  const info = await transporter.sendMail({
    from,
    to: options.to,
    subject: options.subject,
    text: options.text,
    html: options.html,
    attachments: options.attachments?.map(a => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType
    }))
  });

  return { id: info.messageId };
}

const mailRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.addHook('preHandler', requireRole('admin'));

  // 1. POST /api/admin/exams/:id/publish
  fastify.post('/admin/exams/:id/publish', async (request, reply) => {
    const { id } = request.params as { id: string };

    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    // Mark results published
    await db.update(schema.exams)
      .set({ resultsPublished: true })
      .where(eq(schema.exams.id, id));

    // Fetch all submitted attempts for this exam with student info & result status
    const submittedAttempts = await db.select({
      attemptId: schema.attempts.id,
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      email: schema.students.email,
      resultStatus: schema.results.status
    })
      .from(schema.attempts)
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .leftJoin(schema.results, eq(schema.attempts.id, schema.results.attemptId))
      .where(and(
        eq(schema.attempts.examId, id),
        sql`attempts.status in ('submitted', 'auto_submitted')`
      ));

    let enqueued = 0;
    let skipped = 0;
    let skippedPendingReview = 0;

    for (const item of submittedAttempts) {
      if (item.resultStatus === 'pending_review') {
        skippedPendingReview++;
        continue;
      }
      if (!item.email || !item.email.includes('@')) {
        skipped++;
        continue;
      }

      const subject = `Mock Result: ${exam.title} — ${item.rollNo}`;

      // Insert into mail_queue (unique per examId, studentId)
      await db.insert(schema.mailQueue)
        .values({
          examId: id,
          studentId: item.studentId,
          toEmail: item.email,
          subject,
          status: 'pending',
          tries: 0
        })
        .onConflictDoNothing();

      enqueued++;
    }

    if (enqueued > 0) {
      triggerLocalMailDispatch(fastify.log);
    }

    return reply.send({
      success: true,
      enqueuedCount: enqueued,
      skippedNoEmailCount: skipped,
      skippedPendingReviewCount: skippedPendingReview
    });
  });

  // 2. GET /api/admin/exams/:id/mail-status
  fastify.get('/admin/exams/:id/mail-status', async (request, reply) => {
    const { id } = request.params as { id: string };

    const studentsInExam = await db.select({
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      email: schema.students.email,
      status: schema.mailQueue.status,
      lastError: schema.mailQueue.lastError
    })
      .from(schema.attempts)
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .leftJoin(schema.mailQueue, and(eq(schema.mailQueue.examId, id), eq(schema.mailQueue.studentId, schema.students.id)))
      .where(eq(schema.attempts.examId, id));

    let pending = 0;
    let sending = 0;
    let sent = 0;
    let failed = 0;
    let skipped = 0;

    const studentList = studentsInExam.map(s => {
      let st: 'pending' | 'sending' | 'sent' | 'failed' | 'skipped' = 'skipped';
      if (!s.email) {
        skipped++;
      } else if (s.status === 'sent') {
        sent++;
        st = 'sent';
      } else if (s.status === 'failed') {
        failed++;
        st = 'failed';
      } else if (s.status === 'sending') {
        sending++;
        st = 'sending';
      } else if (s.status === 'pending') {
        pending++;
        st = 'pending';
      } else {
        skipped++;
      }

      return {
        studentId: s.studentId,
        rollNo: s.rollNo,
        name: s.name,
        email: s.email,
        status: st,
        lastError: s.lastError
      };
    });

    const resp: MailStatusResponse = {
      examId: id,
      total: studentsInExam.length,
      pending,
      sending,
      sent,
      failed,
      skipped,
      students: studentList
    };

    return reply.send(resp);
  });

  // 3. POST /api/admin/exams/:id/mail/retry-failed
  fastify.post('/admin/exams/:id/mail/retry-failed', async (request, reply) => {
    const { id } = request.params as { id: string };

    const updated = await db.update(schema.mailQueue)
      .set({
        status: 'pending',
        tries: 0,
        lastError: null
      })
      .where(and(
        eq(schema.mailQueue.examId, id),
        eq(schema.mailQueue.status, 'failed')
      ))
      .returning({ id: schema.mailQueue.id });

    if (updated.length > 0) {
      triggerLocalMailDispatch(fastify.log);
    }

    return reply.send({ retriedCount: updated.length });
  });

  // 4. GET /api/admin/exams/:id/students/:studentId/report.pdf
  // Supports ?force=1 (regenerate bypassing cache) and ?allowPending=1 (teacher preview before full review)
  fastify.get('/admin/exams/:id/students/:studentId/report.pdf', async (request, reply) => {
    const { id, studentId } = request.params as { id: string; studentId: string };
    const query = (request.query as { force?: string; allowPending?: string }) || {};
    const force = query.force === '1' || query.force === 'true';
    const allowPending = query.allowPending === '1' || query.allowPending === 'true';

    const pdfBuffer = await generateStudentReportPdf(id, studentId, { force, allowPending });

    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="report_${studentId}.pdf"`);
    return reply.send(pdfBuffer);
  });

  // 4b. GET /api/admin/exams/:id/report.pdf (Class / Exam-wide PDF summary report)
  fastify.get('/admin/exams/:id/report.pdf', async (request, reply) => {
    const { id } = request.params as { id: string };
    const [exam] = await db.select({ title: schema.exams.title }).from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    const pdfBuffer = await generateClassReportPdf(id);
    const safeName = exam.title.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || id;

    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="Class_Report_${safeName}.pdf"`);
    return reply.send(pdfBuffer);
  });

  // 5. POST /api/admin/mail/test
  fastify.post('/admin/mail/test', async (request, reply) => {
    const { to } = (request.body as any) || {};
    if (!to || !to.includes('@')) {
      throw new AppError(400, 'INVALID_EMAIL', 'Valid recipient email required');
    }

    try {
      const result = await sendEmail({
        to,
        subject: 'Test Email - Elite Mock Test',
        text: 'This is a test email confirming that email sending is working properly.',
        html: '<p>This is a test email confirming that email sending is working properly.</p>'
      });

      return reply.send({ success: true, message: `Test mail successfully sent to ${to}`, id: result.id });
    } catch (err: any) {
      throw new AppError(500, 'MAIL_ERROR', `Failed to send test email: ${err.message}`);
    }
  });

  // 6. POST /api/admin/exams/:id/mail/send-selected
  fastify.post('/admin/exams/:id/mail/send-selected', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { studentIds } = (request.body as { studentIds: string[] }) || {};

    if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0) {
      throw new AppError(400, 'INVALID_INPUT', 'At least one student must be selected');
    }

    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    const students = await db.select({
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      email: schema.students.email
    })
      .from(schema.students)
      .where(inArray(schema.students.id, studentIds));

    let enqueued = 0;
    let skipped = 0;

    for (const student of students) {
      if (!student.email || !student.email.includes('@')) {
        skipped++;
        continue;
      }

      const subject = `Mock Result: ${exam.title} — ${student.rollNo}`;

      await db.insert(schema.mailQueue)
        .values({
          examId: id,
          studentId: student.studentId,
          toEmail: student.email,
          subject,
          status: 'pending',
          tries: 0,
          lastError: null
        })
        .onConflictDoUpdate({
          target: [schema.mailQueue.examId, schema.mailQueue.studentId],
          set: {
            status: 'pending',
            tries: 0,
            lastError: null,
            toEmail: student.email,
            subject
          }
        });

      enqueued++;
    }

    return reply.send({ success: true, enqueuedCount: enqueued, skippedNoEmailCount: skipped });
  });

  // 7. POST /api/admin/exams/:id/students/:studentId/mail/send-now
  fastify.post('/admin/exams/:id/students/:studentId/mail/send-now', async (request, reply) => {
    const { id, studentId } = request.params as { id: string; studentId: string };

    const [exam] = await db.select().from(schema.exams).where(eq(schema.exams.id, id)).limit(1);
    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    const [student] = await db.select().from(schema.students).where(eq(schema.students.id, studentId)).limit(1);
    if (!student) throw new AppError(404, 'NOT_FOUND', 'Student not found');

    if (!student.email || !student.email.includes('@')) {
      throw new AppError(400, 'NO_EMAIL', `Student ${student.rollNo} does not have a valid email address`);
    }

    // Never send a student report email before all speaking/explain reviews are finalized
    const [resStatus] = await db.select({ status: schema.results.status })
      .from(schema.results)
      .where(and(eq(schema.results.examId, id), eq(schema.results.studentId, student.id)))
      .limit(1);
    if (resStatus?.status === 'pending_review') {
      throw new AppError(409, 'REPORT_PENDING_REVIEW', 'Cannot send report yet: teacher review is still pending for this student.');
    }

    const subject = `Mock Result: ${exam.title} — ${student.rollNo}`;

    // Atomically claim the row so we don't collide with the background mail worker
    const [existingMail] = await db.select({ status: schema.mailQueue.status })
      .from(schema.mailQueue)
      .where(and(eq(schema.mailQueue.examId, id), eq(schema.mailQueue.studentId, student.id)))
      .limit(1);

    if (existingMail?.status === 'sending') {
      throw new AppError(409, 'MAIL_ALREADY_SENDING', 'An email for this student is already being sent');
    }

    const [claimed] = await db.insert(schema.mailQueue)
      .values({
        examId: id,
        studentId: student.id,
        toEmail: student.email,
        subject,
        status: 'sending',
        tries: 1
      })
      .onConflictDoUpdate({
        target: [schema.mailQueue.examId, schema.mailQueue.studentId],
        set: {
          status: 'sending',
          toEmail: student.email,
          subject
        },
        where: sql`${schema.mailQueue.status} <> 'sending'`
      })
      .returning({ id: schema.mailQueue.id });

    if (!claimed) {
      throw new AppError(409, 'MAIL_ALREADY_SENDING', 'An email for this student is already being sent');
    }

    try {
      const [pdfBuffer, analysis] = await Promise.all([
        generateStudentReportPdf(id, student.id),
        getStudentAnalysis(id, student.id).catch(() => null)
      ]);

      const emailContent = buildReportEmailHtml({
        studentName: student.name,
        rollNo: student.rollNo,
        examTitle: exam.title,
        total: analysis?.total,
        passed: analysis?.passed,
        gradeLabel: analysis?.gradeLabel,
        correctCount: analysis?.correctCount,
        wrongCount: analysis?.wrongCount,
        unansweredCount: analysis?.unansweredCount
      });

      const result = await sendEmail({
        to: student.email,
        subject,
        text: emailContent.text,
        html: emailContent.html,
        attachments: [
          {
            filename: `Exam_Performance_Report_${student.rollNo}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      });

      await db.update(schema.mailQueue)
        .set({
          status: 'sent',
          sentAt: new Date(),
          lastError: null
        })
        .where(and(
          eq(schema.mailQueue.examId, id),
          eq(schema.mailQueue.studentId, student.id)
        ));

      return reply.send({ success: true, messageId: result.id, message: `Report successfully delivered to ${student.email}` });
    } catch (err: any) {
      await db.update(schema.mailQueue)
        .set({
          status: 'failed',
          lastError: err.message || String(err)
        })
        .where(and(
          eq(schema.mailQueue.examId, id),
          eq(schema.mailQueue.studentId, student.id)
        ));

      throw new AppError(500, 'MAIL_DELIVERY_FAILED', `Failed to send email: ${err.message}`);
    }
  });
};

export const autoPrefix = '/api';
export default mailRoutes;
