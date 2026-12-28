# Elite Mock Test

A full-stack timed test platform designed for **300 concurrent students** on a local college LAN or cloud host. Built with **plain, everyday language** so students always know what to do next and teachers can run tests without any technical jargon.

---

## Key Features

- **Student App (`apps/student`)**:
  - Roll number sign-in with single-active-session enforcement.
  - Automatic transition from waiting screen to live test (checks every 10 seconds, no reload needed).
  - Supports **Multiple Choice (MCQ)**, **Speaking**, **Choose & Explain**, and **Typing** questions.
  - Quick microphone check before speaking tests (Google Chrome recommended).
  - Seeded per-student question and option shuffling (server-authoritative).
  - Batched answer saving (every 15s) with offline persistence on the device (`localStorage` for MCQs, `IndexedDB` for speaking audio backups).
  - Split-screen layout with mobile-friendly **Questions** drawer, passage/code formatting, keyboard shortcuts (`←`/`→`, `1`–`4`), and a visible tab-leave reminder banner.
  - Correct answers and topics are always stripped from student responses.

- **Teacher Portal (`apps/admin`)**:
  - **Test Overview**: Live metrics, pass rate, average score, and auto-grading status (`Ready` / `Standby`).
  - **Tests & Question Sheets**: Create tests from ready-made Excel templates, preview/edit/delete questions inline, launch, extend time, end, or start a fresh session (**Start a Fresh Session** vs **Add to This Test**).
  - **Timing Rules**: **Same End Time** (`FIXED_END`) or **Full Time for Everyone** (`FULL_DURATION`), optional late-join cutoff, optional batch filter, and optional **Keep Students on the Test Screen** mode.
  - **Live Watch**: Auto-updating student progress bars, live scores, screen-lock alerts, attempt inspection drawer, force submit, and reset controls.
  - **Speaking Review**: Student-grouped review overlay with audio playback speed controls, transcript comparison, rubric key points, accepted alternatives, bulk approval of clean answers, **Auto-Review Answers**, CSV export, and audio cleanup.
  - **Results & Insights**: Summary KPIs, topic mastery heatmap, score distribution and weak-topic charts, per-student PDF reports, Excel export, and configurable scoring.
  - **Email Reports**: Test email check, send-all or send-selected report dispatch, retry failed emails, and live delivery tracking.
  - **Students**: Searchable student list with batch/active filters, CSV/Excel upload, CSV download, inline edit, password reset, and deactivate actions.
  - **Accessible UI**: Unified `ink` / `surface` / `line` / `brand` design system (see [`DESIGN.md`](DESIGN.md)), mobile navigation drawer, keyboard-accessible rows and modals, `FeedbackProvider` in-app confirm dialogs and toasts, reduced-motion support, and lazy-loaded routes.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Language** | TypeScript (full-stack) |
| **Monorepo** | pnpm workspaces (`apps/student`, `apps/admin`, `apps/api`, `packages/shared`) |
| **Frontend** | React 18, Vite, Tailwind CSS, TanStack Query, Zustand, Recharts |
| **Backend** | Node 20, Fastify, `@fastify/cookie`, `@fastify/autoload` |
| **Database** | PostgreSQL 16 + Drizzle ORM |
| **Excel & PDF** | `exceljs`, `pdfkit` |
| **Speaking Scoring** | `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, `q8`) |
| **DevOps & QA** | Docker Compose, Nginx, Vitest, Playwright, k6 |

---

## Quick Start (Docker Compose)

```bash
git clone <repo-url> elite-mock-test
cd elite-mock-test
cp .env.example .env
docker compose up -d --build
```

Services started:
- `db`: PostgreSQL 16 tuned for concurrent connections
- `api`: Stateless Fastify API replicas
- `worker`: Background scheduler, auto-submit, speaking scorer, and mail processor
- `web`: Nginx serving static builds and reverse-proxying `/api`

### Seed Demo Data
```bash
docker compose exec api pnpm seed
```
Creates:
- Teacher/admin account (fresh database only): `elite` / `elite@123` (override with `ADMIN_USERNAME` / `ADMIN_PASSWORD`; existing credentials are never overwritten).
- Demo students (`CS21001` .. `CS21300`, default password = roll number).
- Demo questions and a ready-to-run mock test.

Access URLs:
- **Student App**: `http://localhost/`
- **Teacher Portal**: `http://localhost/admin`

---

## Local Development (Without Docker)

```bash
pnpm install
pnpm seed

pnpm dev:api     # Fastify API (:3000)
pnpm dev:student # Student Vite Dev Server (:5173)
pnpm dev:admin   # Teacher Vite Dev Server (:5174)
pnpm dev:worker  # Standalone background worker
```

---

## Testing, Type Checking & Builds

```bash
pnpm test           # Unit & integration tests (Vitest)
pnpm typecheck      # TypeScript checks across all workspaces
pnpm build          # Build all workspaces
pnpm build:student  # Build shared + student app
pnpm build:admin    # Build shared + teacher app
```

---

## Speaking & Multi-Type Tests

Tests support `mcq`, `speak`, `choose_explain`, and `typing` questions:
- **Voice capture:** Browser speech-to-text (`SpeechRecognition` / `webkitSpeechRecognition`) paired with `MediaRecorder` audio backup (stored in object storage).
- **Auto-grading:** Post-exam semantic scoring via `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, `dtype: 'q8'`), loaded lazily when a teacher starts scoring after a test ends.
- **Template columns:** Download ready-made `.xlsx` templates from `Tests -> New Test -> Download Template` (`GET /api/admin/questions/template.xlsx?type=mcq|speak|choose_explain|typing|mixed`). Optional columns include `type`, `explain_on`, `prep_seconds`, `speak_seconds`, and `key_points` (`point:marks | point:marks`).

Optional environment tuning:
- `SPEAKING_COVERED_THRESHOLD` (default `0.65`)
- `SPEAKING_PARTIAL_THRESHOLD` (default `0.45`)
- `SPEAKING_BORDERLINE_BAND` (default `0.05`)
- `SPEAKING_WINDOW_SIZE` (default `40`) / `SPEAKING_WINDOW_STEP` (default `20`)

### Dual Scoring Engines: MiniLM vs OpenRouter Batch LLM

In **Speaking Review**, teachers can choose between two engines before clicking run:

1. **`Engine: MiniLM (Local)`** — runs `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, `q8`) 100% locally on the Scorer service (free, unlimited, zero external quota). Automatic per-answer Pass-2 LLM judging is **off by default** (opt in only via `LLM_JUDGE_AUTO_PASS2=true`).
2. **`Engine: OpenRouter (Batch LLM)`** — runs in the background (`{ async: true }`, polled via `GET /api/admin/exams/:id/speaking/batch-judge-status`) and converts all unfinalized non-empty student answers per question into collision-proof anonymous batches (`A0542` codes, never sending student names/emails/full roll numbers):
   - Default model: `nvidia/nemotron-3.5-lightning:free` (`batchSize: 25`, `reasoning: { enabled: false }`, no hard client timeout, retries on `429` or missing IDs, logs HTTP 200 upstream error payloads).
   - **Verification & cross-check:** clamps every score to `[0, maxMarks]`, saves `pointResults.llmVerdict` (model, feedback, per-point reasons), keeps the prior `minilmScore`, and flags `contradiction` (opposite-meaning trap) or `llm_minilm_mismatch` (`> 25%` delta).
   - **Approval gate:** OpenRouter **always** writes `status: "review"` — it never auto-finalizes grades without teacher approval. Teachers can compare `MiniLM` vs `LLM` side-by-side in the review modal and one-click approve unflagged answers via **Approve Clean** (`POST /api/admin/exams/:id/speaking/approve-clean`).
   - **PDF freshness guard:** Student PDF scorecards (`GET /api/admin/exams/:id/students/:studentId/report.pdf`) include every question (MCQ, speaking, choose-and-explain, typing, code snippets), use versioned cache keys (`reports/{examId}/{studentId}_{computedAtMs}.pdf`), and return `409 REPORT_PENDING_REVIEW` until all reviews are finalized (teachers can preview drafts with `?allowPending=1`). Class summary PDFs are available at `GET /api/admin/exams/:id/report.pdf`.

OpenRouter environment variables (set on **both** the API and Scorer services):
```env
LLM_JUDGE_PROVIDER=openrouter
LLM_JUDGE_MODEL=nvidia/nemotron-3.5-lightning:free
LLM_JUDGE_API_KEY=<your-openrouter-key>
```
*(Free-tier note: OpenRouter standard free accounts allow 50 requests/day; check remaining quota anytime via `GET https://openrouter.ai/api/v1/key`. For `groq`, set `LLM_JUDGE_PROVIDER=groq` and `LLM_JUDGE_MODEL=openai/gpt-oss-20b`.)*

Docker note: `deploy/Dockerfile.api` uses `node:20-slim` (Debian slim) because `@huggingface/transformers` requires native libraries (`onnxruntime-node`, `sharp`).

---

## Documentation

- [`docs/SRS.md`](docs/SRS.md) — Full Software Requirements Specification (SRS), architecture & deployment diagrams, ERD, state machines, workflows, and live code reference.
- [`DESIGN.md`](DESIGN.md) — Color tokens (`ink`, `surface`, `line`, `brand`), typography, buttons, dialogs, and accessibility rules.
- [`docs/runbook.md`](docs/runbook.md) — Test-day checklist and teacher operations guide.
- [`docs/api.md`](docs/api.md) — Backend HTTP API reference.
- [`docs/agents.md`](docs/agents.md) — Workspace layout and module ownership.
