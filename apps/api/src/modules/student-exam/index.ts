import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { eq, and, desc, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../../db/client.js';
import { requireRole } from '../../lib/session.js';
import { AppError } from '../../lib/errors.js';
import {
  checkCanEnterExam,
  calculateAttemptDeadline,
  calculateRemainingSeconds,
  ExamTimeConfig
} from '../../lib/time.js';
import { generateQuestionOrder } from '../../lib/shuffle.js';
import { computeAttemptResults } from '../results/index.js';
import {
  SaveAnswerSchema,
  BatchSaveAnswersSchema,
  SecurityEventSchema,
  StudentHomeResponse,
  StudentAttemptResponse,
  StudentQuestionItem,
  StudentSpokenAnswerItem,
  MAX_TRANSCRIPT_LENGTH,
  MAX_AUDIO_BYTES,
  SPOKEN_UPLOAD_GRACE_MS
} from '@elite/shared';
import { uploadObject, isStorageAvailable } from '../../lib/storage.js';

// Short-lived in-memory caches cut thousands of identical DB reads during exam bursts
// while keeping admin changes (start/stop/extend) visible within ~10s. Disabled in tests.
const CACHE_ENABLED = process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true';
const LIVE_EXAMS_TTL_MS = 10_000;
const EXAM_META_TTL_MS = 10_000;
const POOL_TTL_MS = 60_000;

let liveExamsCache: { expiresAt: number; data: (typeof schema.exams.$inferSelect)[] } | null = null;
const examCache = new Map<string, { expiresAt: number; data: typeof schema.exams.$inferSelect | null }>();
const poolCache = new Map<string, { expiresAt: number; data: { questionId: string; groupId: string | null }[] }>();

async function getLiveExamsCached() {
  const now = Date.now();
  if (CACHE_ENABLED && liveExamsCache && liveExamsCache.expiresAt > now) {
    return liveExamsCache.data;
  }
  const data = await db.select().from(schema.exams)
    .where(eq(schema.exams.status, 'live'))
    .orderBy(desc(schema.exams.startedAt));
  if (CACHE_ENABLED) {
    liveExamsCache = { expiresAt: now + LIVE_EXAMS_TTL_MS, data };
  }
  return data;
}

async function getExamCached(examId: string) {
  const now = Date.now();
  const hit = examCache.get(examId);
  if (CACHE_ENABLED && hit && hit.expiresAt > now) {
    return hit.data;
  }
  const [row] = await db.select().from(schema.exams).where(eq(schema.exams.id, examId)).limit(1);
  const data = row || null;
  if (CACHE_ENABLED) {
    examCache.set(examId, { expiresAt: now + EXAM_META_TTL_MS, data });
  }
  return data;
}

async function getExamPoolCached(examId: string) {
  const now = Date.now();
  const hit = poolCache.get(examId);
  if (CACHE_ENABLED && hit && hit.expiresAt > now) {
    return hit.data;
  }
  const data = await db.select({
    questionId: schema.examQuestions.id,
    groupId: schema.examQuestions.groupId
  })
    .from(schema.examQuestions)
    .where(eq(schema.examQuestions.examId, examId));
  if (CACHE_ENABLED && data.length > 0) {
    poolCache.set(examId, { expiresAt: now + POOL_TTL_MS, data });
  }
  return data;
}

const studentExamRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // All student routes require 'student' role
  fastify.addHook('preHandler', requireRole('student'));

  // Browser & SEB verification check
  fastify.get('/browser-check', async (request, reply) => {
    const ua = (request.headers['user-agent'] as string) || '';
    const isSeb = /SEB|SafeExamBrowser/i.test(ua) || !!request.headers['x-safeexambrowser-requesthash'];
    return reply.send({
      isSeb,
      userAgent: ua,
      safeBrowserSupported: true
    });
  });

  // Download Safe Exam Browser (.seb) config file
  fastify.get('/exams/:examId/seb-config', async (request, reply) => {
    const { examId } = request.params as { examId: string };
    const appUrl = process.env.APP_URL || 'http://localhost:5173';
    const escapeXml = (s: string) =>
      s.replace(/&/g, '&amp;')
       .replace(/</g, '&lt;')
       .replace(/>/g, '&gt;')
       .replace(/"/g, '&quot;')
       .replace(/'/g, '&apos;');
    const startUrl = escapeXml(`${appUrl}/`);
    const sebXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>startURL</key>
  <string>${startUrl}</string>
  <key>sendBrowserExamKey</key>
  <true/>
  <key>browserWindowAllowReload</key>
  <false/>
  <key>showTaskBar</key>
  <true/>
  <key>allowQuit</key>
  <true/>
</dict>
</plist>`;
    reply.header('Content-Type', 'application/seb');
    reply.header('Content-Disposition', `attachment; filename="elite-mock-exam-${examId}.seb"`);
    return reply.send(sebXml);
  });

  // 1. GET /api/student/home
  fastify.get('/home', async (request, reply) => {
    const student = request.sessionUser!;
    const now = new Date();

    // Short TTL cache (skipped in tests so instant state changes reflect immediately)
    const liveExams = await getLiveExamsCached();
    
    // Find eligible live exam using student.batch already loaded by requireRole()
    const activeExam = liveExams.find(e => !e.batchFilter || e.batchFilter === student.batch);

    if (!activeExam) {
      // Check if student recently submitted an exam
      const [lastAttempt] = await db.select({
        attemptId: schema.attempts.id,
        examId: schema.attempts.examId,
        status: schema.attempts.status
      })
        .from(schema.attempts)
        .where(eq(schema.attempts.studentId, student.id))
        .orderBy(desc(schema.attempts.startedAt))
        .limit(1);

      if (lastAttempt && (lastAttempt.status === 'submitted' || lastAttempt.status === 'auto_submitted')) {
        const resp: StudentHomeResponse = {
          state: 'submitted',
          attemptId: lastAttempt.attemptId,
          alreadySubmitted: true
        };
        return reply.send(resp);
      }

      const resp: StudentHomeResponse = {
        state: 'idle'
      };
      return reply.send(resp);
    }

    // There is an active live exam
    const [existingAttempt] = await db.select().from(schema.attempts)
      .where(and(eq(schema.attempts.examId, activeExam.id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (existingAttempt && existingAttempt.status !== 'in_progress') {
      const resp: StudentHomeResponse = {
        state: 'submitted',
        attemptId: existingAttempt.id,
        alreadySubmitted: true
      };
      return reply.send(resp);
    }

    const timeConfig: ExamTimeConfig = {
      status: activeExam.status,
      startedAt: activeExam.startedAt,
      durationMinutes: activeExam.durationMinutes,
      extraMinutes: activeExam.extraMinutes || 0,
      joinPolicy: activeExam.joinPolicy as any,
      lateJoinCutoffMinutes: activeExam.lateJoinCutoffMinutes,
      hardCloseAt: activeExam.hardCloseAt
    };

    let canEnterResult = checkCanEnterExam(timeConfig, now);
    // If student already has in_progress attempt, they can resume even if late cutoff has passed
    if (existingAttempt && existingAttempt.status === 'in_progress') {
      if (now.getTime() < existingAttempt.deadlineAt.getTime()) {
        canEnterResult = { canEnter: true };
      } else {
        canEnterResult = { canEnter: false, reason: 'Attempt deadline has expired' };
      }
    }

    const remainingSecs = existingAttempt
      ? calculateRemainingSeconds(existingAttempt.deadlineAt, now)
      : activeExam.durationMinutes * 60;

    const speakingRows = await db.select({ id: schema.examQuestions.id })
      .from(schema.examQuestions)
      .where(and(
        eq(schema.examQuestions.examId, activeExam.id),
        inArray(schema.examQuestions.type, ['speak', 'choose_explain'])
      ))
      .limit(1);

    const resp: StudentHomeResponse = {
      state: 'live',
      exam: {
        id: activeExam.id,
        title: activeExam.title,
        durationMinutes: activeExam.durationMinutes,
        canEnter: canEnterResult.canEnter,
        reason: canEnterResult.reason,
        remainingSeconds: remainingSecs,
        hasSpeaking: speakingRows.length > 0
      },
      attemptId: existingAttempt?.id
    };

    return reply.send(resp);
  });

  // 2. POST /api/student/exams/:examId/start
  fastify.post('/exams/:examId/start', async (request, reply) => {
    const { examId } = request.params as { examId: string };
    const student = request.sessionUser!;
    const now = new Date();

    // Fetch exam metadata and existing attempt in parallel (student already loaded by requireRole)
    const [exam, existingRows] = await Promise.all([
      getExamCached(examId),
      db.select().from(schema.attempts)
        .where(and(eq(schema.attempts.examId, examId), eq(schema.attempts.studentId, student.id)))
        .limit(1)
    ]);

    if (!exam) throw new AppError(404, 'NOT_FOUND', 'Exam not found');

    if (exam.batchFilter && exam.batchFilter !== student.batch) {
      throw new AppError(403, 'FORBIDDEN', 'You are not eligible for this exam');
    }

    // Idempotent resume if attempt already exists
    const existing = existingRows[0];
    if (existing) {
      return reply.send({ attemptId: existing.id });
    }

    // Check entry permission
    const timeConfig: ExamTimeConfig = {
      status: exam.status,
      startedAt: exam.startedAt,
      durationMinutes: exam.durationMinutes,
      extraMinutes: exam.extraMinutes || 0,
      joinPolicy: exam.joinPolicy as any,
      lateJoinCutoffMinutes: exam.lateJoinCutoffMinutes,
      hardCloseAt: exam.hardCloseAt
    };

    const entry = checkCanEnterExam(timeConfig, now);
    if (!entry.canEnter) {
      throw new AppError(403, 'ENTRY_DENIED', entry.reason || 'Cannot enter exam at this time');
    }

    // Cached question pool (avoids hundreds of identical DB scans during exam start bursts)
    const poolRows = await getExamPoolCached(examId);

    if (poolRows.length === 0) {
      throw new AppError(400, 'NO_QUESTIONS', 'Exam has no questions uploaded yet');
    }

    const poolQuestions = poolRows.map(p => ({ id: p.questionId, groupId: p.groupId }));
    const effectiveCount =
      exam.questionsPerStudent && exam.questionsPerStudent > 0
        ? Math.min(exam.questionsPerStudent, poolQuestions.length)
        : poolQuestions.length;

    // Seeded shuffle for question & option order (preserves group clusters)
    const { seed, questionOrder } = generateQuestionOrder({
      examId,
      studentId: student.id,
      poolQuestions,
      questionsPerStudent: effectiveCount,
      shuffleQuestions: exam.shuffleQuestions !== false,
      shuffleOptions: exam.shuffleOptions !== false
    });

    // Deadline calculation
    const deadlineAt = calculateAttemptDeadline(timeConfig, now);

    const ua = (request.headers['user-agent'] as string) || '';
    const isSeb = /SEB|SafeExamBrowser/i.test(ua) || !!request.headers['x-safeexambrowser-requesthash'];

    const [attempt] = await db.insert(schema.attempts).values({
      examId,
      studentId: student.id,
      status: 'in_progress',
      startedAt: now,
      deadlineAt,
      seed,
      questionOrder,
      tabSwitches: 0,
      securityViolations: 0,
      isSafeBrowser: isSeb,
      clientMeta: { userAgent: ua, isSeb }
    }).onConflictDoNothing({
      target: [schema.attempts.examId, schema.attempts.studentId]
    }).returning();

    if (attempt) {
      return reply.status(201).send({ attemptId: attempt.id });
    }

    // Concurrent start race: another request inserted the attempt first
    const [racedExisting] = await db.select({ id: schema.attempts.id })
      .from(schema.attempts)
      .where(and(eq(schema.attempts.examId, examId), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!racedExisting) {
      throw new AppError(500, 'ATTEMPT_CREATE_FAILED', 'Could not create or load exam attempt');
    }

    return reply.send({ attemptId: racedExisting.id });
  });

  // 3. GET /api/student/attempts/:id
  fastify.get('/attempts/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const student = request.sessionUser!;
    const now = new Date();

    const [attempt] = await db.select().from(schema.attempts)
      .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!attempt) {
      throw new AppError(404, 'NOT_FOUND', 'Attempt not found or access denied');
    }

    // Lazy auto-submit check if deadline passed (atomic conditional update)
    if (attempt.status === 'in_progress' && now.getTime() > attempt.deadlineAt.getTime()) {
      const [updated] = await db.update(schema.attempts)
        .set({ status: 'auto_submitted', submittedAt: attempt.deadlineAt })
        .where(and(eq(schema.attempts.id, attempt.id), eq(schema.attempts.status, 'in_progress')))
        .returning({ id: schema.attempts.id });
      if (updated) {
        attempt.status = 'auto_submitted';
        await computeAttemptResults(attempt.id);
      } else {
        const [fresh] = await db.select({ status: schema.attempts.status })
          .from(schema.attempts)
          .where(eq(schema.attempts.id, attempt.id))
          .limit(1);
        if (fresh) attempt.status = fresh.status;
      }
    }

    const remainingSeconds = calculateRemainingSeconds(attempt.deadlineAt, now);

    // Fetch question bodies
    const qOrder = attempt.questionOrder as { qid: string; options: string[] }[];
    const qids = qOrder.map(q => q.qid);

    // Fetch question bodies, existing answers, spoken answers, and exam config in parallel
    const [qRows, userAnswers, userSpokenAnswers, exam] = await Promise.all([
      db.select({
        id: schema.examQuestions.id,
        type: schema.examQuestions.type,
        explainOn: schema.examQuestions.explainOn,
        prepSeconds: schema.examQuestions.prepSeconds,
        speakSeconds: schema.examQuestions.speakSeconds,
        groupId: schema.examQuestions.groupId,
        paragraph: schema.examQuestions.paragraph,
        concept: schema.examQuestions.concept,
        topic: schema.examQuestions.topic,
        bodyMd: schema.examQuestions.bodyMd,
        codeSnippet: schema.examQuestions.codeSnippet,
        codeLang: schema.examQuestions.codeLang,
        optionA: schema.examQuestions.optionA,
        optionB: schema.examQuestions.optionB,
        optionC: schema.examQuestions.optionC,
        optionD: schema.examQuestions.optionD
      })
        .from(schema.examQuestions)
        .where(inArray(schema.examQuestions.id, qids)),
      db.select().from(schema.answers).where(eq(schema.answers.attemptId, id)),
      db.select({
        questionId: schema.spokenAnswers.questionId,
        transcript: schema.spokenAnswers.transcript,
        audioKey: schema.spokenAnswers.audioKey,
        durationMs: schema.spokenAnswers.durationMs,
        sttError: schema.spokenAnswers.sttError,
        savedAt: schema.spokenAnswers.savedAt
      }).from(schema.spokenAnswers).where(eq(schema.spokenAnswers.attemptId, id)),
      getExamCached(attempt.examId)
    ]);

    const qMap = new Map(qRows.map(q => [q.id, q]));

    // Build stripped question items (NEVER includes correct, keyPoints, topic, or subtopic)
    let hasSpeaking = false;
    const questions: StudentQuestionItem[] = qOrder.map((item, index) => {
      const q = qMap.get(item.qid);
      const qType = (q?.type || 'mcq') as 'mcq' | 'speak' | 'choose_explain';
      if (qType === 'speak' || qType === 'choose_explain') {
        hasSpeaking = true;
      }

      const optionTexts: Record<string, string> = {
        a: q?.optionA || '',
        b: q?.optionB || '',
        c: q?.optionC || '',
        d: q?.optionD || ''
      };

      // speak-only questions have no options; item.options has shuffled original keys for mcq/choose_explain
      const options = qType === 'speak'
        ? []
        : item.options.map(key => ({
            key,
            text: optionTexts[key] || ''
          }));

      return {
        index: index + 1,
        qid: item.qid,
        type: qType,
        explainOn: qType === 'choose_explain' ? (q?.explainOn ? q.explainOn.trim().toLowerCase() : null) : null,
        prepSeconds: q?.prepSeconds ?? 30,
        speakSeconds: q?.speakSeconds ?? 120,
        groupId: q?.groupId || null,
        paragraph: q?.paragraph || null,
        concept: q?.concept || null,
        bodyMd: q?.bodyMd || '',
        codeSnippet: q?.codeSnippet,
        codeLang: q?.codeLang,
        options
      };
    });

    const answersMap: Record<string, string | null> = {};
    for (const ans of userAnswers) {
      answersMap[ans.questionId] = ans.chosen;
    }

    const spokenAnswersMap: Record<string, StudentSpokenAnswerItem> = {};
    for (const sp of userSpokenAnswers) {
      spokenAnswersMap[sp.questionId] = {
        transcript: sp.transcript || '',
        audioKey: sp.audioKey,
        durationMs: sp.durationMs,
        sttError: sp.sttError,
        savedAt: sp.savedAt ? sp.savedAt.toISOString() : undefined
      };
    }

    const response: StudentAttemptResponse = {
      serverTime: now.toISOString(),
      deadlineAt: attempt.deadlineAt.toISOString(),
      remainingSeconds,
      status: attempt.status as any,
      questions,
      answers: answersMap,
      spokenAnswers: spokenAnswersMap,
      hasSpeaking,
      tabSwitches: attempt.tabSwitches || 0,
      securityViolations: attempt.securityViolations || 0,
      requireSafeBrowser: exam?.requireSafeBrowser !== false
    };

    return reply.send(response);
  });

  // 4. PUT /api/student/attempts/:id/answers/batch (15s batched flush for 60+ concurrent students)
  fastify.put('/attempts/:id/answers/batch', async (request, reply) => {
    const { id } = request.params as { id: string };
    const student = request.sessionUser!;
    const now = new Date();
    const body = BatchSaveAnswersSchema.parse(request.body);

    const graceMs = 3000;
    const savedRemainingSeconds = await db.transaction(async (tx) => {
      const [locked] = await tx.select({
        status: schema.attempts.status,
        deadlineAt: schema.attempts.deadlineAt,
        questionOrder: schema.attempts.questionOrder
      })
        .from(schema.attempts)
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
        .for('update');

      if (!locked) {
        throw new AppError(404, 'NOT_FOUND', 'Attempt not found');
      }
      if (locked.status !== 'in_progress') {
        throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
      }
      if (now.getTime() > locked.deadlineAt.getTime() + graceMs) {
        throw new AppError(403, 'DEADLINE_EXPIRED', 'Deadline has expired; answers cannot be saved');
      }

      const validQids = new Set(((locked.questionOrder as { qid: string }[]) || []).map(item => item.qid));
      for (const ans of body.answers) {
        if (!validQids.has(ans.qid)) {
          throw new AppError(403, 'INVALID_QUESTION', `Question ${ans.qid} is not assigned to this attempt`);
        }
      }

      for (const ans of body.answers) {
        await tx.insert(schema.answers)
          .values({
            attemptId: id,
            questionId: ans.qid,
            chosen: ans.chosen,
            savedAt: now
          })
          .onConflictDoUpdate({
            target: [schema.answers.attemptId, schema.answers.questionId],
            set: {
              chosen: ans.chosen,
              savedAt: now
            }
          });
      }

      return calculateRemainingSeconds(locked.deadlineAt, now);
    });

    return reply.send({ saved: true, count: body.answers.length, remainingSeconds: savedRemainingSeconds });
  });

  // 4. PUT /api/student/attempts/:id/answers/:qid
  fastify.put('/attempts/:id/answers/:qid', async (request, reply) => {
    const { id, qid } = request.params as { id: string; qid: string };
    const student = request.sessionUser!;
    const now = new Date();

    const [attempt] = await db.select().from(schema.attempts)
      .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!attempt) throw new AppError(404, 'NOT_FOUND', 'Attempt not found');

    if (attempt.status !== 'in_progress') {
      throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
    }

    // Verify question belongs to this student's assigned question order
    const qOrder = (attempt.questionOrder as { qid: string }[]) || [];
    if (!qOrder.some(item => item.qid === qid)) {
      throw new AppError(403, 'INVALID_QUESTION', 'Question is not assigned to this attempt');
    }

    // Check deadline + 3 seconds grace period
    const graceMs = 3000;
    if (now.getTime() > attempt.deadlineAt.getTime() + graceMs) {
      throw new AppError(403, 'DEADLINE_EXPIRED', 'Deadline has expired; answer cannot be saved');
    }

    const body = SaveAnswerSchema.parse(request.body);

    // Lock attempt row so answer save cannot race past submit / autosubmit
    const savedRemainingSeconds = await db.transaction(async (tx) => {
      const [locked] = await tx.select({
        status: schema.attempts.status,
        deadlineAt: schema.attempts.deadlineAt
      })
        .from(schema.attempts)
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
        .for('update');

      if (!locked) {
        throw new AppError(404, 'NOT_FOUND', 'Attempt not found');
      }
      if (locked.status !== 'in_progress') {
        throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
      }
      if (now.getTime() > locked.deadlineAt.getTime() + graceMs) {
        throw new AppError(403, 'DEADLINE_EXPIRED', 'Deadline has expired; answer cannot be saved');
      }

      await tx.insert(schema.answers)
        .values({
          attemptId: id,
          questionId: qid,
          chosen: body.chosen,
          savedAt: now
        })
        .onConflictDoUpdate({
          target: [schema.answers.attemptId, schema.answers.questionId],
          set: {
            chosen: body.chosen,
            savedAt: now
          }
        });

      return calculateRemainingSeconds(locked.deadlineAt, now);
    });

    return reply.send({ saved: true, remainingSeconds: savedRemainingSeconds });
  });

  // 4b. PUT /api/student/attempts/:id/spoken/:qid
  fastify.put('/attempts/:id/spoken/:qid', async (request, reply) => {
    const { id, qid } = request.params as { id: string; qid: string };
    const student = request.sessionUser!;
    const now = new Date();

    const [attempt] = await db.select().from(schema.attempts)
      .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!attempt) {
      throw new AppError(404, 'NOT_FOUND', 'Attempt not found');
    }

    if (attempt.status !== 'in_progress') {
      throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
    }

    const qOrder = (attempt.questionOrder as { qid: string }[]) || [];
    if (!qOrder.some(item => item.qid === qid)) {
      throw new AppError(403, 'INVALID_QUESTION', 'Question is not assigned to this attempt');
    }

    if (now.getTime() > attempt.deadlineAt.getTime() + SPOKEN_UPLOAD_GRACE_MS) {
      throw new AppError(403, 'DEADLINE_EXPIRED', 'Deadline and upload grace period have expired');
    }

    let transcript = '';
    let durationMs: number | null = null;
    let sttError: string | null = null;
    let audioBuffer: Buffer | null = null;
    let audioMime = 'audio/webm';

    if (request.isMultipart()) {
      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === 'file') {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          for await (const chunk of part.file) {
            totalBytes += chunk.length;
            if (totalBytes > MAX_AUDIO_BYTES) {
              throw new AppError(413, 'AUDIO_TOO_LARGE', `Audio file exceeds ${MAX_AUDIO_BYTES / (1024 * 1024)} MB limit`);
            }
            chunks.push(chunk);
          }
          if (part.file.truncated) {
            throw new AppError(413, 'AUDIO_TOO_LARGE', `Audio file exceeds ${MAX_AUDIO_BYTES / (1024 * 1024)} MB limit`);
          }
          audioBuffer = Buffer.concat(chunks);
          audioMime = part.mimetype || 'audio/webm';
        } else {
          const val = String(part.value ?? '');
          if (part.fieldname === 'transcript') transcript = val;
          else if (part.fieldname === 'durationMs') {
            const parsed = Number(val);
            durationMs = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
          } else if (part.fieldname === 'sttError') {
            sttError = val.trim() || null;
          }
        }
      }
    } else {
      const body = (request.body as any) || {};
      transcript = typeof body.transcript === 'string' ? body.transcript : '';
      if (body.durationMs != null) {
        const parsed = Number(body.durationMs);
        durationMs = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
      }
      sttError = typeof body.sttError === 'string' && body.sttError.trim() ? body.sttError.trim() : null;
    }

    if (transcript.length > MAX_TRANSCRIPT_LENGTH) {
      throw new AppError(400, 'TRANSCRIPT_TOO_LONG', `Transcript exceeds ${MAX_TRANSCRIPT_LENGTH} characters`);
    }

    let audioKey: string | null = null;
    if (audioBuffer && audioBuffer.length > 0) {
      const ext = audioMime.includes('mp4') ? 'mp4' : audioMime.includes('ogg') ? 'ogg' : 'webm';
      const candidateKey = `spoken/${id}/${qid}.${ext}`;
      if (isStorageAvailable) {
        await uploadObject(candidateKey, audioBuffer, audioMime);
        audioKey = candidateKey;
      } else {
        audioKey = null;
      }
    }

    const saved = await db.transaction(async (tx) => {
      const [locked] = await tx.select({
        status: schema.attempts.status,
        deadlineAt: schema.attempts.deadlineAt
      })
        .from(schema.attempts)
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
        .for('update');

      if (!locked) {
        throw new AppError(404, 'NOT_FOUND', 'Attempt not found');
      }
      if (locked.status !== 'in_progress') {
        throw new AppError(409, 'ATTEMPT_NOT_IN_PROGRESS', 'Exam attempt is already submitted');
      }
      if (now.getTime() > locked.deadlineAt.getTime() + SPOKEN_UPLOAD_GRACE_MS) {
        throw new AppError(403, 'DEADLINE_EXPIRED', 'Deadline and upload grace period have expired');
      }

      const [existingSpoken] = await tx.select({
        audioKey: schema.spokenAnswers.audioKey,
        originalTranscript: schema.spokenAnswers.originalTranscript,
        transcript: schema.spokenAnswers.transcript
      })
        .from(schema.spokenAnswers)
        .where(and(
          eq(schema.spokenAnswers.attemptId, id),
          eq(schema.spokenAnswers.questionId, qid)
        ))
        .limit(1);

      const finalAudioKey = audioKey ?? existingSpoken?.audioKey ?? null;
      const preservedOriginal = existingSpoken?.originalTranscript ?? existingSpoken?.transcript ?? transcript;
      const editedValue = existingSpoken ? transcript : null;

      await tx.insert(schema.spokenAnswers)
        .values({
          attemptId: id,
          questionId: qid,
          transcript,
          originalTranscript: transcript,
          editedTranscript: null,
          audioKey: finalAudioKey,
          durationMs,
          sttError,
          status: 'pending',
          savedAt: now
        })
        .onConflictDoUpdate({
          target: [schema.spokenAnswers.attemptId, schema.spokenAnswers.questionId],
          set: {
            transcript,
            originalTranscript: preservedOriginal,
            editedTranscript: editedValue,
            audioKey: finalAudioKey,
            durationMs,
            sttError,
            savedAt: now
          }
        });

      return {
        audioKey: finalAudioKey,
        remainingSeconds: calculateRemainingSeconds(locked.deadlineAt, now)
      };
    });

    return reply.send({
      saved: true,
      audioKey: saved.audioKey,
      savedAt: now.toISOString(),
      remainingSeconds: saved.remainingSeconds
    });
  });

  // 5. POST /api/student/attempts/:id/submit
  fastify.post('/attempts/:id/submit', async (request, reply) => {
    const { id } = request.params as { id: string };
    const student = request.sessionUser!;

    const [attempt] = await db.select().from(schema.attempts)
      .where(and(eq(schema.attempts.id, id), eq(schema.attempts.studentId, student.id)))
      .limit(1);

    if (!attempt) throw new AppError(404, 'NOT_FOUND', 'Attempt not found');

    if (attempt.status === 'in_progress') {
      // Atomic conditional update prevents double-submit race conditions
      const [updated] = await db.update(schema.attempts)
        .set({
          status: 'submitted',
          submittedAt: new Date()
        })
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.status, 'in_progress')))
        .returning({ id: schema.attempts.id });

      if (updated) {
        await computeAttemptResults(id);
      }
    }

    return reply.send({ status: 'submitted' });
  });

  // 6. POST /api/student/attempts/:id/tab-event
  fastify.post('/attempts/:id/tab-event', async (request, reply) => {
    const { id } = request.params as { id: string };
    const student = request.sessionUser!;

    const [updated] = await db.update(schema.attempts)
      .set({
        tabSwitches: sql`${schema.attempts.tabSwitches} + 1`,
        securityViolations: sql`${schema.attempts.securityViolations} + 1`
      })
      .where(and(
        eq(schema.attempts.id, id),
        eq(schema.attempts.studentId, student.id),
        eq(schema.attempts.status, 'in_progress')
      ))
      .returning();

    if (updated && (updated.securityViolations || 0) > 3) {
      await db.update(schema.attempts)
        .set({ status: 'auto_submitted', submittedAt: new Date() })
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.status, 'in_progress')));

      await db.insert(schema.auditLog).values({
        actor: student.rollNo || student.name,
        action: 'AUTO_SUBMIT_CHEAT',
        details: {
          attemptId: id,
          studentId: student.id,
          reason: 'Exceeded 3 security warnings (tab switch)',
          violations: updated.securityViolations
        }
      });
    }

    return reply.status(204).send();
  });

  // 7. POST /api/student/attempts/:id/security-event
  fastify.post('/attempts/:id/security-event', async (request, reply) => {
    const { id } = request.params as { id: string };
    const student = request.sessionUser!;
    const body = SecurityEventSchema.parse(request.body);

    const isTabOrBlur = body.eventType === 'tab_switch' || body.eventType === 'window_blur';

    const [updated] = await db.update(schema.attempts)
      .set({
        securityViolations: sql`${schema.attempts.securityViolations} + 1`,
        tabSwitches: isTabOrBlur ? sql`${schema.attempts.tabSwitches} + 1` : sql`${schema.attempts.tabSwitches}`
      })
      .where(and(
        eq(schema.attempts.id, id),
        eq(schema.attempts.studentId, student.id),
        eq(schema.attempts.status, 'in_progress')
      ))
      .returning();

    if (!updated) {
      return reply.status(204).send();
    }

    await db.insert(schema.auditLog).values({
      actor: student.rollNo || student.name,
      action: 'SECURITY_VIOLATION',
      details: {
        attemptId: id,
        studentId: student.id,
        eventType: body.eventType,
        details: body.details
      }
    });

    if ((updated.securityViolations || 0) > 3) {
      await db.update(schema.attempts)
        .set({ status: 'auto_submitted', submittedAt: new Date() })
        .where(and(eq(schema.attempts.id, id), eq(schema.attempts.status, 'in_progress')));

      await db.insert(schema.auditLog).values({
        actor: student.rollNo || student.name,
        action: 'AUTO_SUBMIT_CHEAT',
        details: {
          attemptId: id,
          studentId: student.id,
          reason: `Exceeded 3 security warnings (${body.eventType})`,
          violations: updated.securityViolations
        }
      });
    }

    return reply.status(204).send();
  });
};

export const autoPrefix = '/api/student';
export default studentExamRoutes;
