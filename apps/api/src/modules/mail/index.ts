import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { eq, and, sql, desc, inArray } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import { generateStudentReportPdf } from './pdf.js';
import { MailStatusResponse } from '@elite/shared';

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
      console.warn('Brevo REST API failed:', err.message);
      if (!process.env.RESEND_API_KEY && !process.env.SMTP_USER) throw err;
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

    // Fetch all submitted attempts for this exam with student info
    const submittedAttempts = await db.select({
      attemptId: schema.attempts.id,
      studentId: schema.students.id,
      rollNo: schema.students.rollNo,
      name: schema.students.name,
      email: schema.students.email
    })
      .from(schema.attempts)
      .innerJoin(schema.students, eq(schema.attempts.studentId, schema.students.id))
      .where(and(
        eq(schema.attempts.examId, id),
        sql`attempts.status in ('submitted', 'auto_submitted')`
      ));

    let enqueued = 0;
    let skipped = 0;

    for (const item of submittedAttempts) {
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

    return reply.send({
      success: true,
      enqueuedCount: enqueued,
      skippedNoEmailCount: skipped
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

    return reply.send({ retriedCount: updated.length });
  });

  // 4. GET /api/admin/exams/:id/students/:studentId/report.pdf
  fastify.get('/admin/exams/:id/students/:studentId/report.pdf', async (request, reply) => {
    const { id, studentId } = request.params as { id: string; studentId: string };

    const pdfBuffer = await generateStudentReportPdf(id, studentId);

    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="report_${studentId}.pdf"`);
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

    const subject = `Mock Result: ${exam.title} — ${student.rollNo}`;
    const escapeHtml = (s: string) =>
      s.replace(/&/g, '&amp;')
       .replace(/</g, '&lt;')
       .replace(/>/g, '&gt;')
       .replace(/"/g, '&quot;')
       .replace(/'/g, '&#39;');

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
      const pdfBuffer = await generateStudentReportPdf(id, student.id);

      const result = await sendEmail({
        to: student.email,
        subject,
        text: `Dear ${student.name},\n\nPlease find attached your mock exam score and topic performance report.\n\nBest regards,\nElite Mock Test Team`,
        html: `<p>Dear <b>${escapeHtml(student.name)}</b> (Roll No: <b>${escapeHtml(student.rollNo)}</b>),</p><p>Please find attached your mock exam score and topic performance report.</p><p>Best regards,<br><b>Elite Mock Test Team</b></p>`,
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
