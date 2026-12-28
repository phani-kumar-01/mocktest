# Elite Mock Test

A robust, full-stack normalised mock examination portal designed to run timed exams for **300 concurrent students** on a local college LAN server or cloud host with zero cost.

---

## Key Features

- **Student Portal**:
  - Roll number authentication with single-active-session enforcement.
  - Automatic transition from idle state to live exam via 5-second polling (no page reloads).
  - Seeded per-student question and option shuffling (server-authoritative).
  - Optimistic UI with offline `localStorage` retry queue for resilience against lab Wi-Fi drops.
  - Clean split-screen layout: Markdown question text + code snippet on left, 4 option cards on right.
  - Question palette (answered, unanswered, marked for review) and keyboard shortcuts (`←`/`→`, `1`–`4`).
  - Strict security: Correct answers and topics are completely stripped from all student responses.

- **Admin Console**:
  - Live Exam Monitor with real-time answer progress bars, tab-switch audit counters, and emergency controls.
  - Live controls: Start now, Stop, and Extend Time (+5m, +10m) with instant deadline shifts.
  - Question Bank with Excel upload, dry-run validation with row/field errors, and preview before confirmation.
  - Student directory with bulk CSV/XLSX import and one-click password resets.
  - Join policies: `FIXED_END` (synchronized end) vs. `FULL_DURATION` (rolling 60 minutes).

- **Normalised Evaluation & Analytics**:
  - Standard normalised **0–100% exam scoring** by default, with optional configurable assignment weightage.
  - Pass/fail determination and configurable grade tiers (`Distinction`, `First Class`, `Merit`, `Pass`).
  - Topic mastery analysis (Strong ≥ 70%, Average 50–69%, Weak < 50%) and student topic heatmaps.
  - Class weak topics bar chart identifying curriculum areas needing revision.
  - Excel results export with Results, Topic Matrix, and Class Weak Topics sheets.
  - Automated email dispatch with personalized 2-page PDF scorecards and review questions.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Language** | TypeScript (full-stack) |
| **Monorepo** | pnpm workspaces |
| **Frontend** | React 18, Vite, Tailwind CSS, TanStack Query, Zustand, Recharts |
| **Backend** | Node 20, Fastify, `@fastify/cookie`, `@fastify/autoload` |
| **Database** | PostgreSQL 16 + Drizzle ORM |
| **Excel & PDF** | `exceljs`, `pdfkit` |
| **DevOps & QA** | Docker Compose, Nginx, Vitest, Playwright, k6 |

---

## Quick Start (Docker Compose)

### 1. Clone & Configure
```bash
git clone <repo-url> elite-mock-test
cd elite-mock-test
cp .env.example .env
```

### 2. Start Services
```bash
docker compose up -d --build
```
This launches:
- `db`: PostgreSQL 16 tuned for 200 concurrent connections
- `api`: 2 stateless Fastify replicas
- `worker`: Background scheduler, auto-submit, and mail processor
- `web`: Nginx serving the static React build and reverse proxying `/api`

### 3. Seed Demo Data
```bash
docker compose exec api pnpm seed
```
Creates:
- Admin account (fresh database only): `elite` / `elite@123` — override with `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Existing admin credentials are never reset by the seed scripts.
- 300 Students: `CS21001` .. `CS21300` (Default password = roll number)
- 200 Questions across 10 Python topics with code snippets
- Ready-to-run mock exam

Access URLs:
- **Student Portal**: `http://localhost/`
- **Admin Console**: `http://localhost/admin`

---

## Local Development (Without Docker)

The project includes built-in standalone database support via embedded PostgreSQL 16:

```bash
# 1. Install dependencies
pnpm install

# 2. Seed database
pnpm seed

# 3. Start development servers
pnpm dev:api     # Fastify API (:3000)
pnpm dev:student # Student Vite Dev Server (:5173)
pnpm dev:admin   # Admin Vite Dev Server (:5174)
pnpm dev:worker  # Standalone Worker process
```

---

## Testing & Quality Assurance

Run the comprehensive test suite:

```bash
# Unit & integration tests
pnpm test

# Type checking across all workspaces
pnpm typecheck

# Production build test
pnpm build
```

---

## Operational Documentation

Refer to [`docs/runbook.md`](docs/runbook.md) for the complete exam-day checklist, proctor procedures, and troubleshooting guidelines.

---

## Speaking Exams Setup

Speaking exams support `mcq`, `speak`, and `choose_explain` questions with browser speech-to-text (`SpeechRecognition` / `webkitSpeechRecognition`, language `en-IN`), parallel `MediaRecorder` audio backup (uploaded to Neon Object Storage), post-exam semantic scoring via `@huggingface/transformers@4.3.2` (`Xenova/all-MiniLM-L6-v2`, `dtype: 'q8'`), and mandatory teacher review before publishing/emailing results.

### Environment Variables (Optional Tuning)
- `SPEAKING_COVERED_THRESHOLD` (default `0.65`) — similarity cut-off for full marks
- `SPEAKING_PARTIAL_THRESHOLD` (default `0.45`) — similarity cut-off for half marks
- `SPEAKING_BORDERLINE_BAND` (default `0.05`) — flags similarities near cut-offs for teacher attention
- `SPEAKING_WINDOW_SIZE` (default `40`) / `SPEAKING_WINDOW_STEP` (default `20`) — overlapping transcript window size

### Docker / Render Notes
- `deploy/Dockerfile.api` uses `node:20-slim` (Debian slim) instead of Alpine because `@huggingface/transformers` depends on native libraries (`onnxruntime-node`, `sharp`).
- The embedding model is loaded lazily only when an admin clicks **Start Scoring** after the exam ends (and pauses automatically if any exam goes live).
- Pre-download the model during build if you want zero first-score cold start. On memory-constrained hosts (e.g. 512 MB free Render), run `pnpm dev:worker` against the same `DATABASE_URL` on a laptop if needed.

### Authoring Speaking Questions (Excel)
Download the updated template from `GET /api/admin/questions/template.xlsx`. New optional columns:
- `type`: `mcq` (default), `speak`, or `choose_explain`
- `explain_on`: original option key (`A`/`B`/`C`/`D`) that opens the speaking panel for `choose_explain`
- `prep_seconds`: preparation timer (default `30`)
- `speak_seconds`: speaking timer (default `120`)
- `key_points`: `point:marks | point:marks` (required for `speak` and `choose_explain`)

Legacy 13-column MCQ spreadsheets continue to import as `mcq`.
