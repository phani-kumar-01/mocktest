# Workspace Layout & Module Ownership

Current monorepo structure:

- **Shared Package (`packages/shared/src/**`)**: Shared TypeScript types and contracts (`admin.ts`, `auth.ts`, `exam.ts`, `question.ts`, `result.ts`).
- **Student App (`apps/student/src/**`)**:
  - `Login.tsx` — Roll number sign-in.
  - `Home.tsx` — Waiting screen, live test entry, and submitted screen.
  - `MicCheck.tsx` — Pre-test microphone and speech check.
  - `Exam.tsx` — Split-screen test UI, mobile **Questions** drawer, and tab-leave reminder banner (`role="alert"`).
  - `Palette.tsx` — Question navigation grid (answered, unanswered, marked, current).
  - `SpeakingPanel.tsx` — Prep/record/review panel with offline retry.
  - `TypingPanel.tsx` — Passage typing test with local draft saving.
  - `SubmitModal.tsx` — Accessible finish-test confirmation modal.
  - `store.ts` & `lib/spokenQueue.ts` — Zustand state, 15s batched answer sync, `localStorage` & `IndexedDB` queues.
- **Teacher Portal (`apps/admin/src/**`)**:
  - `shell/AdminLogin.tsx`, `shell/AdminShell.tsx` — Teacher sign-in and responsive layout with mobile drawer.
  - `components/Feedback.tsx` — Shared `FeedbackProvider` / `useFeedback()` (`role="alertdialog"` confirm modal + toast banners).
  - `dashboard/DashboardView.tsx` — Test overview, KPIs, and quick actions.
  - `exams/ExamsView.tsx`, `EditExamModal.tsx`, `ExamPreviewModal.tsx` — Test creation, templates, Excel upload, inline question edit/delete, and launch/stop/extend/new-run controls.
  - `monitor/MonitorView.tsx` — Live Watch table, student attempt inspection drawer, force submit, and reset.
  - `speaking/SpeakingReviewView.tsx` — Student-grouped speaking review modal, audio playback, rubric scoring, CSV export, and audio cleanup.
  - `results/ResultsView.tsx` — Results table, topic heatmap, Recharts insights, student drilldown drawer, and PDF/Excel export.
  - `mail/MailDispatchView.tsx` — Email test, bulk/selected report dispatch, and delivery tracker.
  - `students/StudentsView.tsx` — Student list, filters, CSV/Excel upload, CSV download, edit, password reset, and deactivate.
- **Backend API & Jobs (`apps/api/src/**`)**:
  - `modules/auth/**` — Student & teacher authentication and sessions.
  - `modules/student-exam/**` — Test delivery, batched answers, spoken/typing answers, submit, and security/tab events.
  - `modules/admin-exams/**` — Test CRUD, per-exam question import/edit/delete, live controls, monitor, and student management.
  - `modules/questions/**` — Excel templates and question parsing/validation.
  - `modules/results/**` — Scoring, analytics, topic matrix, and Excel export.
  - `modules/mail/**` — PDF generation and email dispatch.
  - `jobs/**` — Auto-submit, scheduler, results compute, speaking scorer, and mail queue workers.
- **Design System (`DESIGN.md`)**: Shared tokens (`ink`, `surface`, `line`, `brand`), typography, buttons, and accessibility standards.
- **DevOps & QA**: `docker-compose.yml`, `deploy/**`, `scripts/**`, `tests/**`, `docs/runbook.md`, `docs/api.md`.
