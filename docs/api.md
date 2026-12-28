# Elite Mock Test — API Contract

Base path `/api`. JSON everywhere (except file uploads/downloads). Errors: `{ "error": { "code": "STRING", "message": "text" } }` with proper HTTP status. Auth via httpOnly cookie `sid`. Roles: `student`, `admin` (presented as **Teacher** in the UI).

## 1. Auth (`/api/auth`)
- `POST /auth/student/login` — `{rollNo, password}` -> `{user: {id, rollNo, name, mustChangePassword}}` + sets httpOnly `sid` cookie (revokes older student sessions).
- `POST /auth/admin/login` — `{username, password}` -> `{user}` + sets httpOnly `sid` cookie.
- `POST /auth/logout` — `204` (supports `?role=student|admin`)
- `GET /auth/me` — `{role, user}` or `401` (supports `?role=student|admin`)
- `POST /auth/change-password` — `{oldPassword, newPassword}` -> `204`

## 2. Student Engine (`/api/student`)
- `GET /student/home` — `{ state: "idle" | "live" | "submitted", exam?: {id, title, durationMinutes, canEnter, reason?, remainingSeconds?, hasSpeaking?}, attemptId?, alreadySubmitted?: boolean }`
- `POST /student/exams/:examId/start` — `{attemptId}`
- `GET /student/attempts/:id` — `{ serverTime, deadlineAt, remainingSeconds, status, securityViolations, requireSafeBrowser, questions: [...], answers: {[qid]: key} }` (never includes correct answers or topics)
- `PUT /student/attempts/:id/answers/:qid` — `{chosen: "a"|"b"|"c"|"d"|null}` -> `{saved: true, remainingSeconds}`
- `PUT /student/attempts/:id/answers/batch` — `{answers: [{qid, chosen}]}` -> `{saved: true, remainingSeconds}`
- `PUT /student/attempts/:id/spoken/:qid` — multipart (`audio`, `transcript`, `durationMs`, `sttError?`) or JSON -> `{saved: true, audioKey?, savedAt, remainingSeconds}`
- `PUT /student/attempts/:id/typing/:qid` — `{typedText, durationMs, backspaceCount}` -> `{wpm, accuracyPct}`
- `POST /student/attempts/:id/submit` — `{status: "submitted"}` (idempotent)
- `POST /student/attempts/:id/tab-event` — `204`
- `POST /student/attempts/:id/security-event` — `{eventType, details?}` -> `204`

## 3. Teacher Tests, Control & Students (`/api/admin`)
- `GET /admin/exams` — list tests
- `POST /admin/exams` — create test
- `GET /admin/exams/:id` — test details
- `PUT /admin/exams/:id` — update settings (`durationMinutes` locked while live; use extend)
- `DELETE /admin/exams/:id` — delete (draft only)
- `POST /admin/exams/:id/start` — launch test
- `POST /admin/exams/:id/stop` — end test and auto-submit active attempts
- `POST /admin/exams/:id/extend` — `{minutes}` -> extend active deadlines
- `POST /admin/exams/:id/restart` — `{mode: "separate"|"merge", title?}` -> fresh session or add to existing test
- `GET /admin/exams/:id/monitor` — counts + live student progress list
- `GET /admin/attempts/:id/inspect` — detailed question-by-question view for Live Watch
- `POST /admin/attempts/:id/force-submit` — submit a student's test immediately
- `POST /admin/attempts/:id/reset` — clear attempt & answers so student can restart
- `GET /admin/students` — list students (`?search=`)
- `POST /admin/students` — create student
- `PUT /admin/students/:id` — update name, email, batch, active status
- `DELETE /admin/students/:id` — deactivate student
- `POST /admin/students/import` — multipart CSV/XLSX upload
- `POST /admin/students/:id/reset-password` — reset password to roll number

## 4. Questions & Templates (`/api/admin`)
- `GET /admin/questions/template.xlsx?type=mcq|speak|choose_explain|typing|mixed` — download template
- `GET /admin/exams/:id/questions` — list questions, answers, rubrics, and topics for preview
- `POST /admin/exams/:id/questions/import` — multipart `.xlsx` upload directly into a test
- `PUT /admin/exams/:id/questions/:questionId` — edit prompt, marks, prep/speak timers, explanation
- `DELETE /admin/exams/:id/questions/:questionId` — delete question from a test

## 5. Speaking Review & Auto-Grading (`/api/admin`)
- `GET /admin/scorer/health` — auto-grading status (`online` / `sleeping` / unconfigured)
- `GET /admin/exams/:id/speaking/scoring-status` — counts and active state
- `POST /admin/exams/:id/speaking/start-scoring` — start post-exam auto-grading
- `POST /admin/exams/:id/speaking/retry-failed` — re-queue failed spoken answers
- `POST /admin/exams/:id/speaking/batch-judge` — `{includeFinal?, batchSize?, async?}` run OpenRouter/Groq bulk LLM judging over all unfinalized non-empty answers in anonymous `A0542`-coded batches (default `batchSize: 25` for OpenRouter, `50` otherwise, no hard client timeout). Clamps scores to `[0, maxMarks]`, saves `pointResults.llmVerdict` + `minilmScore`, flags `contradiction` & `llm_minilm_mismatch` (>25% delta), keeps `status: "review"` for teacher approval. With `async: true`, returns `202` immediately to avoid proxy timeouts. Returns `{examId, provider, model, batchSize, totalBatches, batchesProcessed, judgedCount, ungradedCount, skippedFinalCount, skippedEmptyCount, skippedNoRubricCount, contradictionCount, mismatchCount}`
- `GET /admin/exams/:id/speaking/batch-judge-status` — poll live progress (`running`, `hasRun`, `batchesProcessed`, `totalBatches`, `judgedCount`, `error`) of an async batch-judge job
- `POST /admin/exams/:id/speaking/approve-clean` — approve all unflagged `review` answers (ignoring informational `llm_judged`) in one batch, recompute affected attempts once each, and invalidate PDF caches -> `{approvedCount, attemptsRecomputed}`
- `GET /admin/exams/:id/speaking/reviews` — list all spoken responses for review
- `GET /admin/exams/:id/speaking/calibration` — auto-grade match metrics vs. teacher scores
- `PUT /admin/speaking/:id/review` — `{finalScore, teacherNote?}` -> confirm score & recalculate
- `GET /admin/speaking/:id/audio` — stream recorded audio backup
- `DELETE /admin/exams/:id/speaking/audio` — remove stored audio recordings to free space

## 6. Results & Analytics (`/api/admin`)
- `POST /admin/exams/:id/compute` — recalculate results and topic scores
- `GET /admin/exams/:id/results` — student rows + summary KPIs
- `GET /admin/exams/:id/analytics` — post-exam analytics (hardest questions, score spread, typing summary, pending review count)
- `GET /admin/exams/:id/topic-matrix` — `{topics, rows, classWeak}`
- `GET /admin/exams/:id/students/:studentId/analysis` — detailed student breakdown + question review
- `GET /admin/exams/:id/export.xlsx` — Excel export
- `PUT /admin/exams/:id/scoring` — update assignment marks and recalculate

## 7. Email Reports & PDF (`/api/admin`)
- `POST /admin/exams/:id/publish` — share results and schedule emails for all students
- `POST /admin/exams/:id/mail/send-selected` — `{studentIds: []}` -> schedule selected emails
- `POST /admin/exams/:id/students/:studentId/mail/send-now` — generate report and send immediately
- `GET /admin/exams/:id/mail-status` — delivery summary and per-student status
- `POST /admin/exams/:id/mail/retry-failed` — retry failed sends
- `GET /admin/exams/:id/report.pdf` — generate/stream class-wide summary PDF (KPIs, score distribution, topic mastery bars, hardest questions, leaderboard)
- `GET /admin/exams/:id/students/:studentId/report.pdf` — generate/download finalized full-question student PDF (`?force=1` bypasses versioned cache, `?allowPending=1` allows teacher draft preview). Returns `409 REPORT_PENDING_REVIEW` if speaking/explain reviews are not yet finalized.
- `POST /admin/mail/test` — `{to}` send a test email
