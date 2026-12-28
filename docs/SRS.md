# Elite Mock Test — Software Requirements Specification (SRS) & Technical Documentation

> **Version:** 1.0.0 · **Status:** Live / Production Baseline · **Workspace:** `elite-mock-test`
> **Generated from live source code** in [`apps/api`](file:///D:/projects/mocktest/apps/api), [`apps/student`](file:///D:/projects/mocktest/apps/student), [`apps/admin`](file:///D:/projects/mocktest/apps/admin), and [`packages/shared`](file:///D:/projects/mocktest/packages/shared).

---

## Table of Contents

1. [Introduction](#1-introduction)
2. [System Architecture & Deployment Topology](#2-system-architecture--deployment-topology)
3. [Functional Requirements (FR-1 – FR-10)](#3-functional-requirements)
4. [Non-Functional Requirements (NFR-1 – NFR-6)](#4-non-functional-requirements)
5. [Database Design & Entity-Relationship Diagram](#5-database-design--entity-relationship-diagram)
6. [State Machines & Lifecycles](#6-state-machines--lifecycles)
7. [End-to-End Workflows & Sequence Diagrams](#7-end-to-end-workflows--sequence-diagrams)
8. [Live Code Reference](#8-live-code-reference)
9. [API Contract Summary](#9-api-contract-summary)
10. [Configuration, Security & Deployment](#10-configuration-security--deployment)
11. [Testing & Verification Matrix](#11-testing--verification-matrix)

---

## 1. Introduction

### 1.1 Purpose
**Elite Mock Test** is a full-stack, timed online assessment platform built to run **300+ concurrent students** reliably across either a local college LAN (Docker Compose + Nginx) or cloud hosting (Vercel + Render + Neon Postgres & Object Storage). It supports four question modalities:

- **Multiple Choice (`mcq`)**
- **Speaking (`speak`)** — browser STT + audio backup + post-exam semantic grading
- **Choose & Explain (`choose_explain`)** — MCQ branch that triggers a spoken justification when a designated option (`explain_on`) is chosen
- **Typing (`typing`)** — server-authoritative WPM, character accuracy, and word-level mistake capture

### 1.2 Scope
The monorepo (`pnpm` workspaces) comprises four packages:

| Package | Path | Responsibility |
|---|---|---|
| `@elite/api` | [`apps/api`](file:///D:/projects/mocktest/apps/api) | Fastify REST API, Drizzle ORM schema/migrations, background worker jobs, dedicated ML speaking scorer server |
| `@elite/student` | [`apps/student`](file:///D:/projects/mocktest/apps/student) | React 18 SPA for students: waiting room, mic check, split-screen exam engine, offline queue |
| `@elite/admin` | [`apps/admin`](file:///D:/projects/mocktest/apps/admin) | React 18 SPA for teachers: test authoring, live watch, speaking review, analytics, PDF/email dispatch |
| `@elite/shared` | [`packages/shared`](file:///D:/projects/mocktest/packages/shared) | Shared Zod schemas, TypeScript DTOs, and domain constants |

### 1.3 User Classes & Stakeholders

| Role | Internal Key | UI Label | Capabilities |
|---|---|---|---|
| **Student** | `student` | Student | Login by roll number, single active session, mic check, take timed exams, offline answer backup |
| **Teacher / Coordinator** | `admin` | Teacher | Full exam lifecycle, Excel imports, live proctoring, speaking review, results/analytics, email reports |
| **Background Worker** | `system` | Auto-System | Auto-start scheduled exams, auto-submit expired attempts, compute results, drain speaking & mail queues |

### 1.4 Related Documentation
- [`README.md`](file:///D:/projects/mocktest/README.md) — Quick start & overview
- [`DESIGN.md`](file:///D:/projects/mocktest/DESIGN.md) — Unified color tokens (`ink`, `surface`, `line`, `brand`), typography & accessibility standards
- [`docs/api.md`](file:///D:/projects/mocktest/docs/api.md) — Detailed HTTP API endpoint reference
- [`docs/runbook.md`](file:///D:/projects/mocktest/docs/runbook.md) — Test-day operational checklist

---

## 2. System Architecture & Deployment Topology

### 2.1 System Context Diagram

```mermaid
flowchart LR
    S["Student Browser\n(React 18 + Vite)"]
    T["Teacher Portal\n(React 18 + Vite)"]
    API["Fastify Exam API\n(@elite/api :3000)"]
    SCORER["Scorer & Analytics Service\n(scorer-server :3001)"]
    WORKER["Background Worker\n(worker.ts)"]
    DB[("PostgreSQL 16\n(Neon / Docker)")]
    OBJ[("S3 Object Storage\n(Neon Storage)")]
    MAIL["Email Provider\n(SMTP / Resend)"]
    LLM["Optional Pass-2 LLM Judge\n(Gemini / Groq / OpenRouter)"]

    S -->|"HTTPS / Cookies (student_sid)"| API
    T -->|"HTTPS / Cookies (admin_sid)"| API
    API -->|"SQL (Drizzle ORM)"| DB
    API -->|"Audio / PDF Objects"| OBJ
    API -->|"x-scorer-key HTTP"| SCORER
    WORKER -->|"SKIP LOCKED Jobs"| DB
    WORKER -->|"PDF + HTML Reports"| MAIL
    WORKER -->|"MiniLM Embeddings"| SCORER
    SCORER -->|"Pending Spoken Rows"| DB
    SCORER -->|"Optional Flagged Check"| LLM
```

### 2.2 Production Dual-Service Cloud Topology (`render.yaml`)

Designed to keep live exams snappy within a **512 MB RAM** budget (`NODE_OPTIONS=--max-old-space-size=400`):

```mermaid
flowchart LR
    subgraph Client["Static SPAs"]
        ST["Student App\n(apps/student)"]
        AD["Teacher Portal\n(apps/admin)"]
    end

    subgraph Render["Render Web Services"]
        S1["Service 1: elite-mocktest-api\nSTART_WORKER=false\nNo ML model loaded"]
        S2["Service 2: elite-mocktest-scorer\nMiniLM-L6-v2 (q8) pre-warmed\nPost-exam scoring & analytics"]
    end

    subgraph Neon["Neon Platform"]
        PG[("Neon Postgres 16")]
        S3[("Neon Object Storage\nbucket: assets")]
    end

    ST --> S1
    AD --> S1
    S1 -->|"Wake / Poll / Offload"| S2
    S1 --> PG
    S1 --> S3
    S2 --> PG
    S2 --> S3
```

### 2.3 On-Prem LAN Deployment (`docker-compose.yml`)

```mermaid
flowchart LR
    LAN["College Lab Browsers\n(300+ concurrent, shared NAT)"] --> NGINX["Nginx Reverse Proxy\n(web :80, gzip, 15M body)"]
    NGINX -->|"Static SPA /"| NGINX
    NGINX -->|"/api/ keepalive 32"| API1["API Replica 1\n(:3000)"]
    NGINX -->|"/api/ keepalive 32"| API2["API Replica 2\n(:3000)"]
    API1 --> DB[("PostgreSQL 16\nmax_connections=200\nshared_buffers=512MB")]
    API2 --> DB
    WRK["Worker Container\n(1 replica)"] --> DB
    WRK --> MAIL["Mailpit (:1025 dev)\nor SMTP Relay"]
```

### 2.4 Technology Stack

| Layer | Technology | Source |
|---|---|---|
| Language & Runtime | TypeScript 5.5, Node.js 20 (`node:20-slim` for ONNX/sharp native libs) | [`package.json`](file:///D:/projects/mocktest/package.json) |
| Monorepo | pnpm workspaces (`apps/*`, `packages/*`) | [`pnpm-workspace.yaml`](file:///D:/projects/mocktest/pnpm-workspace.yaml) |
| Frontend | React 18, Vite, Tailwind CSS, TanStack Query, Zustand, Recharts | `apps/student`, `apps/admin` |
| Backend | Fastify 4.28, `@fastify/autoload`, `@fastify/cookie`, `@fastify/cors`, `@fastify/multipart`, `@fastify/rate-limit`, `@fastify/static` | [`apps/api/src/app.ts`](file:///D:/projects/mocktest/apps/api/src/app.ts) |
| Database | PostgreSQL 16 + Drizzle ORM 0.33 | [`apps/api/src/db/schema.ts`](file:///D:/projects/mocktest/apps/api/src/db/schema.ts) |
| Object Storage | S3-compatible client (`@aws-sdk/client-s3`, `forcePathStyle: true`) | [`apps/api/src/lib/storage.ts`](file:///D:/projects/mocktest/apps/api/src/lib/storage.ts) |
| Reports & Import | `exceljs` (XLSX templates/import/export), `pdfkit` (student scorecards) | `apps/api/src/modules/mail/pdf.ts` |
| Semantic Grading | `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`, `dtype: 'q8'`) | [`apps/api/src/modules/speaking/scorer.ts`](file:///D:/projects/mocktest/apps/api/src/modules/speaking/scorer.ts) |
| Validation | Zod (shared across client & server) | [`packages/shared/src`](file:///D:/projects/mocktest/packages/shared/src) |
| Testing | Vitest, Playwright, k6 | [`tests/`](file:///D:/projects/mocktest/tests) |

---

## 3. Functional Requirements

| ID | Requirement | Description & Acceptance Criteria | Primary Implementation |
|---|---|---|---|
| **FR-1** | **Auth, RBAC & Single Session** | Students log in via roll number + password (bcryptjs). Every new student login revokes prior active student sessions. Separate `student_sid` and `admin_sid` httpOnly cookies (plus legacy `sid` fallback) allow concurrent local testing without collision. Sessions expire after 12 hours. | [`apps/api/src/modules/auth/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/auth/index.ts), [`apps/api/src/lib/session.ts`](file:///D:/projects/mocktest/apps/api/src/lib/session.ts) |
| **FR-2** | **Exam Lifecycle & Timing Rules** | Teachers create, edit, delete (draft only), schedule (`auto_start`), launch, extend (`+extraMinutes`), stop, and restart exams (`separate` fresh session vs `merge` add to existing). Two join policies: `FIXED_END` (all stop together) and `FULL_DURATION` (each gets full timer up to optional `hard_close_at`). Optional `late_join_cutoff_minutes` and `batch_filter`. | [`apps/api/src/lib/time.ts`](file:///D:/projects/mocktest/apps/api/src/lib/time.ts), [`apps/api/src/modules/admin-exams/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/admin-exams/index.ts) |
| **FR-3** | **Question Bank & Excel Import** | Downloadable `.xlsx` templates for `mcq`, `speak`, `choose_explain`, `typing`, and `mixed`. Strict Zod validation enforces required options/correct key for MCQ, `explain_on` for `choose_explain`, and `key_points` (`point:marks`) for speaking items. Inline edit & delete supported in Teacher Portal. | [`packages/shared/src/question.ts`](file:///D:/projects/mocktest/packages/shared/src/question.ts), [`apps/api/src/modules/questions/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/questions/index.ts) |
| **FR-4** | **Student Engine & Offline Sync** | Student waiting room polls every 10s (`GET /api/student/home`) and auto-transitions on launch. Deterministic Mulberry32 PRNG seeded by `FNV-1a(examId:studentId)` shuffles question clusters (keeping shared `groupId` passages together) and MCQ options. Correct answers & topics are always stripped. Answers flush in batches every 15s; MCQ backups persist in `localStorage` scoped to `attemptId`, audio backups in `IndexedDB`. | [`apps/api/src/lib/shuffle.ts`](file:///D:/projects/mocktest/apps/api/src/lib/shuffle.ts), [`apps/api/src/modules/student-exam/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/student-exam/index.ts), [`apps/student/src/store.ts`](file:///D:/projects/mocktest/apps/student/src/store.ts) |
| **FR-5** | **Speaking Capture & Auto-Grading** | Pre-exam microphone check (`MicCheck.tsx`). Browser STT (`SpeechRecognition`) captures transcript paired with `MediaRecorder` audio uploaded to S3 (`MAX_AUDIO_BYTES = 5 MB`, `MAX_TRANSCRIPT_LENGTH = 10,000`, `30s` post-deadline grace). Post-exam worker/scorer normalizes common STT mishears, removes vocal fillers, runs sliding-window cosine similarity via `Xenova/all-MiniLM-L6-v2` (`q8`), flags negations/opposing pairs/borderlines, and optionally invokes Pass-2 LLM judge. | [`apps/api/src/modules/speaking/scorer.ts`](file:///D:/projects/mocktest/apps/api/src/modules/speaking/scorer.ts), [`apps/api/src/jobs/speaking-scorer.ts`](file:///D:/projects/mocktest/apps/api/src/jobs/speaking-scorer.ts), [`apps/api/src/scorer-server.ts`](file:///D:/projects/mocktest/apps/api/src/scorer-server.ts) |
| **FR-6** | **Typing Assessment Engine** | Server-authoritative WPM (`(correctChars / 5) / minutes`, floored at 1s), character-level accuracy percentage, backspace count, and up to 25 word-level mistake entries persisted per attempt/question. | [`apps/api/src/modules/typing/scorer.ts`](file:///D:/projects/mocktest/apps/api/src/modules/typing/scorer.ts), [`apps/api/src/modules/typing/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/typing/index.ts) |
| **FR-7** | **Proctoring & Security Events** | Optional Safe Exam Browser (`.seb` check & download via `/browser-check`). Tracks `fullscreen_exit`, `tab_switch`, `window_blur`, `devtools_opened`, `shortcut_blocked`, and `clipboard_attempt` with `1500ms` client debounce and visible warning banners (`MAX_WARNINGS = 3`). | [`packages/shared/src/exam.ts`](file:///D:/projects/mocktest/packages/shared/src/exam.ts), [`apps/student/src/store.ts`](file:///D:/projects/mocktest/apps/student/src/store.ts) |
| **FR-8** | **Results, Grades & Analytics** | Computes raw score (supporting negative marking and teacher-reviewed speaking scores), scaled exam score, assignment marks, total, pass/fail thresholds (`passTotal`, `passAssignmentMin`, `passExamMin`), configurable `gradeTiers`, and `topic_scores` (`strong` / `average` / `weak`). Results remain `pending_review` until all required speaking rows reach `final`. | [`apps/api/src/modules/results/index.ts`](file:///D:/projects/mocktest/apps/api/src/modules/results/index.ts), [`apps/api/src/modules/results/analytics.ts`](file:///D:/projects/mocktest/apps/api/src/modules/results/analytics.ts) |
| **FR-9** | **PDF Scorecards & Email Queue** | Generates branded PDF reports (`pdfkit`) and HTML summaries. Queues emails atomically in `mail_queue` (`FOR UPDATE SKIP LOCKED`, batch of 5, up to 3 tries). Defense-in-depth guard refuses to send any email while result status is `pending_review`. | [`apps/api/src/jobs/mailqueue.ts`](file:///D:/projects/mocktest/apps/api/src/jobs/mailqueue.ts), [`apps/api/src/modules/mail/pdf.ts`](file:///D:/projects/mocktest/apps/api/src/modules/mail/pdf.ts) |
| **FR-10** | **Live Watch, Audit & Cleanup** | Teacher portal displays live joined/unjoined counts, progress bars, screen-lock alerts, attempt inspection drawer, force submit, and reset. Admin logins and key actions write to `audit_log`. Audio cleanup endpoint frees object storage while preserving transcripts & scores. | [`apps/admin/src/monitor/MonitorView.tsx`](file:///D:/projects/mocktest/apps/admin/src/monitor/MonitorView.tsx), [`apps/admin/src/speaking/SpeakingReviewView.tsx`](file:///D:/projects/mocktest/apps/admin/src/speaking/SpeakingReviewView.tsx) |

---

## 4. Non-Functional Requirements

- **NFR-1 Performance & Concurrency:** Must sustain **300+ concurrent students** behind a single college NAT/Wi-Fi IP. Global rate limit defaults to `10,000 req/min` per IP. Short-lived in-memory caches in `student-exam` (10s exam metadata/live list, 60s question pool) eliminate repeated DB reads during launch bursts.
- **NFR-2 Reliability & Zero Data Loss:** Background queues (`speaking_answers`, `mail_queue`) use PostgreSQL `FOR UPDATE SKIP LOCKED` with automatic stuck-lock reclamation (`10 min` for speaking, `5 min` for mail). Student MCQ answers persist immediately in attempt-scoped `localStorage` and speaking audio in `IndexedDB`.
- **NFR-3 Security & Integrity:** Passwords hashed with `bcryptjs`; sessions stored server-side in PostgreSQL with `httpOnly` + `SameSite` cookies (`secure` in production). Server time is authoritative (`serverOffsetMs` syncs client countdowns). Correct answers, rubrics, and topics are never sent to student endpoints.
- **NFR-4 Resource Efficiency:** API and Scorer services stay under `400 MB` V8 heap (`NODE_OPTIONS=--max-old-space-size=400`). ML scoring **automatically pauses whenever any exam is live** (`isAnyExamLive()`) so CPU/RAM are reserved for students.
- **NFR-5 Accessibility & UX:** Shared `ink` / `surface` / `line` / `brand` Tailwind design system ([`DESIGN.md`](file:///D:/projects/mocktest/DESIGN.md)), `12px` minimum font floor, `tabular-nums` for timers/KPIs, `role="dialog"` / `role="alertdialog"` drawers and confirmations, `prefers-reduced-motion` support, plain non-technical UI copy.
- **NFR-6 Observability:** `/healthz` reports liveness & RSS/heap memory (scorer). `/api/health` performs live checks against Neon Postgres and Neon Object Storage.

---

## 5. Database Design & Entity-Relationship Diagram

Defined in [`apps/api/src/db/schema.ts`](file:///D:/projects/mocktest/apps/api/src/db/schema.ts) (13 PostgreSQL tables via Drizzle ORM).

```mermaid
erDiagram
    admins ||--o{ exams : "created_by"
    admins ||--o{ sessions : "user_id (admin)"
    students ||--o{ sessions : "user_id (student)"
    students ||--o{ attempts : "student_id"
    students ||--o{ results : "student_id"
    students ||--o{ mail_queue : "student_id"

    exams ||--o{ exam_questions : "exam_id"
    exams ||--o{ attempts : "exam_id"
    exams ||--o{ results : "exam_id"
    exams ||--o{ mail_queue : "exam_id"

    attempts ||--o{ answers : "attempt_id"
    attempts ||--o{ spoken_answers : "attempt_id"
    attempts ||--o{ typing_answers : "attempt_id"
    attempts ||--|| results : "attempt_id"
    attempts ||--o{ topic_scores : "attempt_id"

    exam_questions ||--o{ answers : "question_id"
    exam_questions ||--o{ spoken_answers : "question_id"
    exam_questions ||--o{ typing_answers : "question_id"

    exams {
        uuid id PK
        text title
        text status "draft|scheduled|live|ended"
        int duration_minutes
        int extra_minutes
        text join_policy "FIXED_END|FULL_DURATION"
        boolean results_published
        boolean scoring_active
        boolean require_safe_browser
    }
    exam_questions {
        uuid id PK
        uuid exam_id FK
        text topic
        text group_id
        text type "mcq|speak|choose_explain|typing"
        text explain_on "a|b|c|d|null"
        jsonb key_points
        text correct
        numeric marks
    }
    attempts {
        uuid id PK
        uuid exam_id FK
        uuid student_id FK
        text status "in_progress|submitted|auto_submitted"
        timestamptz deadline_at
        bigint seed
        jsonb question_order
        int tab_switches
        int security_violations
    }
    spoken_answers {
        uuid id PK
        uuid attempt_id FK
        uuid question_id FK
        text status "pending|processing|review|final|failed"
        int tries
        timestamptz locked_at
        jsonb point_results
        numeric suggested_score
        numeric final_score
    }
    typing_answers {
        uuid id PK
        uuid attempt_id FK
        uuid question_id FK
        numeric wpm
        numeric accuracy_pct
        int backspace_count
        jsonb mistakes
    }
    results {
        uuid attempt_id PK
        uuid exam_id FK
        uuid student_id FK
        numeric raw_score
        numeric total
        boolean passed
        text grade_label
        text status "pending_review|final"
    }
    mail_queue {
        uuid id PK
        uuid exam_id FK
        uuid student_id FK
        text status "pending|sending|sent|failed"
        int tries
        text last_error
    }
```

### Key Constraints & Indexes
- `sessions`: `sessions_user_type_user_id_idx (user_type, user_id)`
- `exam_questions`: `exam_questions_exam_id_idx`, `exam_questions_exam_topic_idx`, `exam_questions_group_idx`
- `attempts`: `UNIQUE(exam_id, student_id)`, `attempts_exam_status_idx (exam_id, status)`
- `answers`: Composite PK `(attempt_id, question_id)`
- `spoken_answers`: `UNIQUE(attempt_id, question_id)`, `spoken_answers_status_idx`, `spoken_answers_attempt_id_idx`
- `typing_answers`: `UNIQUE(attempt_id, question_id)`, `typing_answers_attempt_id_idx`
- `topic_scores`: Composite PK `(attempt_id, topic, subtopic)`
- `mail_queue`: `UNIQUE(exam_id, student_id)`

---

## 6. State Machines & Lifecycles

### 6.1 Exam Lifecycle
```mermaid
stateDiagram-v2
    [*] --> draft : Teacher creates exam
    draft --> scheduled : Set scheduled_start + auto_start
    draft --> live : Teacher clicks Launch Test
    scheduled --> live : scheduler job (every 5s)
    live --> live : Teacher extends time (+extra_minutes)
    live --> ended : Teacher clicks End Test
    ended --> draft : Restart (mode=separate)
```

### 6.2 Student Attempt Lifecycle
```mermaid
stateDiagram-v2
    [*] --> in_progress : POST /student/exams/:examId/start
    in_progress --> in_progress : Save MCQ / Speaking / Typing
    in_progress --> submitted : Student submits OR Force Submit
    in_progress --> auto_submitted : autosubmit job (deadline_at < now)
    submitted --> [*] : results-compute / computeAttemptResults
    auto_submitted --> [*] : results-compute / computeAttemptResults
```

### 6.3 Speaking Answer Auto-Grading Pipeline
```mermaid
stateDiagram-v2
    [*] --> pending : Audio/transcript uploaded
    pending --> processing : Claimed via FOR UPDATE SKIP LOCKED
    processing --> review : MiniLM (+ optional LLM judge) completes
    processing --> pending : Crash recovery (>10m lock) OR retry (<3 tries)
    processing --> failed : Error after MAX_TRIES = 3
    failed --> pending : Teacher clicks Retry Failed
    review --> final : Teacher confirms / Approve Clean
```

### 6.4 Mail Dispatch Queue
```mermaid
stateDiagram-v2
    [*] --> pending : Publish / Send Selected
    pending --> sending : Claimed in batch of 5 (SKIP LOCKED)
    sending --> sent : SMTP / Resend 2xx
    sending --> pending : Recovery (>5m) OR transient error (<3 tries)
    sending --> failed : >=3 tries OR result still pending_review
    failed --> pending : Teacher clicks Retry Failed
```

---

## 7. End-to-End Workflows & Sequence Diagrams

### 7.1 Student Login & Single-Session Eviction

```mermaid
sequenceDiagram
    actor Student
    participant UI as apps/student
    participant API as POST /api/auth/student/login
    participant DB as PostgreSQL

    Student->>UI: Enter rollNo + password
    UI->>API: { rollNo, password }
    API->>DB: SELECT student WHERE roll_no = ?
    API->>API: bcrypt.compare(password, passwordHash)
    API->>DB: UPDATE sessions SET revoked=true WHERE user_type='student' AND user_id=?
    API->>DB: INSERT INTO sessions (12h expiry)
    API-->>UI: 200 OK + Set-Cookie: student_sid, sid (httpOnly)
    UI->>API: GET /api/student/home (polls every 10s)
```

### 7.2 Exam Entry, Deterministic Shuffling & Batched Saving

```mermaid
sequenceDiagram
    actor Student
    participant Store as Zustand Store (store.ts)
    participant Local as localStorage / IndexedDB
    participant API as apps/api (student-exam)
    participant DB as PostgreSQL

    Student->>API: POST /api/student/exams/:examId/start
    API->>API: checkCanEnterExam() + calculateAttemptDeadline()
    API->>API: generateQuestionOrder(examId:studentId, groupId clusters)
    API->>DB: INSERT attempt (seed, question_order, deadline_at)
    API-->>Store: { serverTime, deadlineAt, questions (no correct/topic), answers }
    Store->>Store: serverOffsetMs = serverTime - Date.now()

    Student->>Store: Select MCQ option
    Store->>Local: Persist immediately (elite_retry_queue_<attemptId>)
    Store->>Store: Debounce batch flush (15s)
    Store->>API: PUT /api/student/attempts/:id/answers/batch
    API->>DB: Upsert answers
    API-->>Store: { saved: true, remainingSeconds }
```

### 7.3 Post-Exam Speaking Auto-Grading Pipeline

```mermaid
flowchart TD
    A["Exam status = 'ended'"] --> B["Teacher clicks Start Scoring"]
    B --> C{"Any exam currently live?"}
    C -- Yes --> D["Pause scoring (409 EXAM_LIVE)"]
    C -- No --> E["Set exams.scoring_active = true"]
    E --> F["Claim 1 row (FOR UPDATE SKIP LOCKED)"]
    F --> G["Normalize STT mishears & strip fillers"]
    G --> H["Split into 40-word windows (step 20) + clauses"]
    H --> I["Xenova/all-MiniLM-L6-v2 (q8) embeddings"]
    I --> J["Cosine similarity vs rubric key_points"]
    J --> K["Negation / opposing-pair / borderline flags"]
    K --> L{"LLM Judge enabled AND flagged?"}
    L -- Yes --> M["Pass 2 LLM Judge verdict"]
    L -- No --> N["Persist point_results + suggested_score"]
    M --> N
    N --> O["Transition status -> 'review'"]
    O --> P["Teacher listens, adjusts & confirms -> 'final'"]
    P --> Q["Recalculate results & topic_scores"]
```

### 7.4 Offline Recovery & Reconnect Workflow

```mermaid
flowchart LR
    OFF["Internet Drops"] --> MCQ["MCQ saved in localStorage\n(scoped to attemptId)"]
    OFF --> SPK["Speaking audio saved in IndexedDB\n(spokenQueue.ts)"]
    OFF --> BADGE["UI badge: 'No internet\n(saved on device)'"]
    BADGE --> ON["Connection Restored"]
    ON --> FL1["flushQueue() sends MCQ batch"]
    ON --> FL2["flushSpokenQueue() uploads audio"]
    FL1 --> OK["UI badge: 'Saved'"]
    FL2 --> OK
```

---

## 8. Live Code Reference

### 8.1 Fastify App Bootstrap & Service Health ([`apps/api/src/app.ts`](file:///D:/projects/mocktest/apps/api/src/app.ts#L50-L108))

```ts
  // High global limit supports 300+ lab students sharing a single college NAT/Wi-Fi IP
  await app.register(rateLimit, {
    max: parseInt(process.env.RATE_LIMIT_GLOBAL_PER_MIN || process.env.RATE_LIMIT_LOGIN_PER_MIN || '10000', 10),
    timeWindow: '1 minute',
    keyGenerator: (req) => (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.ip
  });

  // Render & Kubernetes standard health check
  app.get('/healthz', async () => ({ status: 'ok' }));

  // Autoload all modules
  await app.register(autoLoad, {
    dir: path.join(__dirname, 'modules'),
    ignoreFilter: (p) => p.includes('.test.') || p.includes('.spec.') || p.endsWith('.d.ts')
  });
```

### 8.2 Single-Active-Session Cookie Management ([`apps/api/src/lib/session.ts`](file:///D:/projects/mocktest/apps/api/src/lib/session.ts#L28-L69))

```ts
export async function createSession(reply: FastifyReply, userType: 'student' | 'admin', userId: string) {
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  const [newSession] = await db.insert(schema.sessions).values({
    userType,
    userId,
    expiresAt,
    revoked: false
  }).returning();

  const rawSameSite = (process.env.COOKIE_SAME_SITE || 'lax').toLowerCase();
  const sameSite: 'lax' | 'strict' | 'none' =
    rawSameSite === 'none' || rawSameSite === 'strict' ? rawSameSite : 'lax';
  const secure = process.env.NODE_ENV === 'production' || sameSite === 'none';

  const cookieOptions = { path: '/', httpOnly: true, sameSite, secure, maxAge: 12 * 60 * 60 };

  if (userType === 'admin') {
    reply.setCookie('admin_sid', newSession.id, cookieOptions);
  } else {
    reply.setCookie('student_sid', newSession.id, cookieOptions);
  }
  reply.setCookie('sid', newSession.id, cookieOptions);
  return newSession;
}

export async function revokeStudentSessions(studentId: string) {
  await db.update(schema.sessions)
    .set({ revoked: true })
    .where(and(eq(schema.sessions.userType, 'student'), eq(schema.sessions.userId, studentId)));
}
```

### 8.3 Deterministic Cluster-Preserving Shuffling ([`apps/api/src/lib/shuffle.ts`](file:///D:/projects/mocktest/apps/api/src/lib/shuffle.ts#L4-L24))

```ts
export function createMulberry32(seed: number) {
  let s = Math.floor(seed) >>> 0;
  return function next(): number {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStringToSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
  }
  return h;
}
```

### 8.4 Server-Authoritative Deadline Calculation ([`apps/api/src/lib/time.ts`](file:///D:/projects/mocktest/apps/api/src/lib/time.ts#L67-L92))

```ts
export function calculateAttemptDeadline(exam: ExamTimeConfig, now: Date = new Date()): Date {
  const totalMinutes = exam.durationMinutes + exam.extraMinutes;

  if (exam.joinPolicy === 'FIXED_END') {
    const startedAt = exam.startedAt ? new Date(exam.startedAt) : now;
    return new Date(startedAt.getTime() + totalMinutes * 60 * 1000);
  }

  // FULL_DURATION: starts from current join time
  let deadlineMs = now.getTime() + totalMinutes * 60 * 1000;
  if (exam.hardCloseAt) {
    deadlineMs = Math.min(deadlineMs, exam.hardCloseAt.getTime());
  }
  return new Date(deadlineMs);
}

export function calculateRemainingSeconds(deadlineAt: Date, now: Date = new Date()): number {
  const diffMs = deadlineAt.getTime() - now.getTime();
  return Math.max(0, Math.floor(diffMs / 1000));
}
```

### 8.5 Typing Assessment Scorer ([`apps/api/src/modules/typing/scorer.ts`](file:///D:/projects/mocktest/apps/api/src/modules/typing/scorer.ts#L19-L51))

```ts
export function scoreTypingAttempt(params: {
  referenceText: string;
  typedText: string;
  durationMs: number;
}): TypingScoreResult {
  const ref = (params.referenceText || '').trim();
  const typed = (params.typedText || '').trim();
  const minutes = Math.max(params.durationMs / 60_000, 1 / 60); // floor 1s to avoid Infinity

  const maxLen = Math.max(ref.length, typed.length);
  if (ref.length === 0) {
    return { wpm: 0, accuracyPct: 0, correctChars: 0, totalChars: typed.length, mistakes: [] };
  }

  let correctChars = 0;
  for (let i = 0; i < Math.min(ref.length, typed.length); i++) {
    if (ref[i] === typed[i]) correctChars += 1;
  }

  const accuracyPct = maxLen > 0 ? Number(((correctChars / maxLen) * 100).toFixed(1)) : 0;
  const rawWords = correctChars / 5;
  const wpm = Number((rawWords / minutes).toFixed(1));

  // Capture word-level mismatches (first 25 for feedback/analytics)
  const refWords = ref.split(/\s+/).filter(Boolean);
  const typedWords = typed.split(/\s+/).filter(Boolean);
  const mistakes: TypingMistake[] = [];
  for (let i = 0; i < refWords.length && mistakes.length < 25; i++) {
    const expected = refWords[i];
    const actual = typedWords[i] ?? '';
    if (expected !== actual) mistakes.push({ index: i, expected, actual });
  }
  return { wpm, accuracyPct, correctChars, totalChars: ref.length, mistakes };
}
```

### 8.6 Background Job Worker Interval Guard ([`apps/api/src/worker.ts`](file:///D:/projects/mocktest/apps/api/src/worker.ts#L40-L60))

| Job File | Name | Interval | Purpose |
|---|---|---|---|
| `scheduler.ts` | `scheduler` | `5,000 ms` | Auto-start `scheduled` exams with `autoStart = true` |
| `autosubmit.ts` | `autosubmit` | `5,000 ms` | Auto-submit expired `in_progress` attempts |
| `mailqueue.ts` | `mailqueue` | `5,000 ms` | Claim up to 5 pending emails (`SKIP LOCKED`), attach PDF, send |
| `results-compute.ts` | `results-compute` | `10,000 ms` | Backfill uncomputed results for submitted attempts |
| `speaking-scorer.ts` | `speaking-scorer` | `10,000 ms` | Pause if any exam is live; drain pending spoken rows 1-by-1 |

### 8.7 Neon Object Storage S3 Client ([`apps/api/src/lib/storage.ts`](file:///D:/projects/mocktest/apps/api/src/lib/storage.ts#L20-L30))

```ts
export const s3 = new S3Client({
  endpoint,
  region,
  credentials: {
    accessKeyId: accessKeyId || '',
    secretAccessKey: secretAccessKey || ''
  },
  forcePathStyle: true // Mandatory for Neon Object Storage
});
```

---

## 9. API Contract Summary

All endpoints live under `/api`. Standard error payload: `{ "error": { "code": "STRING", "message": "text" } }`. Full contract in [`docs/api.md`](file:///D:/projects/mocktest/docs/api.md).

| Module | Base Prefix | Key Endpoints |
|---|---|---|
| Auth | `/api/auth` | `POST /student/login`, `POST /admin/login`, `POST /logout`, `GET /me`, `POST /change-password` |
| Student Engine | `/api/student` | `GET /home`, `POST /exams/:examId/start`, `GET /attempts/:id`, `PUT /attempts/:id/answers/batch`, `PUT /attempts/:id/spoken/:qid`, `PUT /attempts/:id/typing/:qid`, `POST /attempts/:id/submit`, `POST /attempts/:id/security-event` |
| Admin Exams & Students | `/api/admin` | `CRUD /exams`, `POST /exams/:id/start\|stop\|extend\|restart`, `GET /exams/:id/monitor`, `GET /attempts/:id/inspect`, `POST /attempts/:id/force-submit\|reset`, `CRUD /students`, `POST /students/import` |
| Questions & Templates | `/api/admin` | `GET /questions/template.xlsx`, `GET /exams/:id/questions`, `POST /exams/:id/questions/import`, `PUT/DELETE /exams/:id/questions/:questionId` |
| Speaking & Scorer | `/api/admin` | `GET /scorer/health`, `POST /exams/:id/speaking/start-scoring\|retry-failed\|batch-judge\|approve-clean`, `GET /exams/:id/speaking/batch-judge-status\|reviews\|calibration`, `PUT /speaking/:id/review`, `GET /speaking/:id/audio`, `DELETE /exams/:id/speaking/audio` |
| Results & Analytics | `/api/admin` | `POST /exams/:id/compute`, `GET /exams/:id/results\|analytics\|topic-matrix\|export.xlsx`, `GET /exams/:id/students/:studentId/analysis`, `PUT /exams/:id/scoring` |
| Mail & PDF | `/api/admin` | `POST /exams/:id/publish`, `POST /exams/:id/mail/send-selected\|retry-failed`, `GET /exams/:id/mail-status`, `GET /exams/:id/report.pdf`, `GET /exams/:id/students/:studentId/report.pdf`, `POST /mail/test` |

---

## 10. Configuration, Security & Deployment

| Variable | Default / Example | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgres://exam:exam@localhost:5432/exam` | PostgreSQL connection string |
| `SESSION_SECRET` | `>=32 chars` | Fastify cookie signing secret |
| `COOKIE_SAME_SITE` | `lax` | `lax` \| `strict` \| `none` (`none` forces `secure: true`) |
| `CORS_ORIGINS` | comma-separated URLs | Allowed origins for cross-domain SPA hosting |
| `START_WORKER` | `true` (`false` on Render S1) | Toggle embedded background worker loop |
| `SCORER_SERVICE_URL` | `https://elite-mocktest-scorer.onrender.com` | Internal URL for dedicated ML scorer service |
| `SCORER_API_KEY` | secret header value | Protects `/internal/*` routes via `x-scorer-key` |
| `AWS_ENDPOINT_URL_S3` | Neon Storage endpoint | S3-compatible object storage URL |
| `NEON_STORAGE_BUCKET` | `assets` | Bucket for speaking audio & cached PDFs |
| `RESEND_API_KEY` / `SMTP_*` | optional | HTTP API (Render free tier) or SMTP relay |
| `SPEAKING_COVERED_THRESHOLD` | `0.65` | Cosine similarity threshold for `covered` |
| `SPEAKING_PARTIAL_THRESHOLD` | `0.45` | Cosine similarity threshold for `partial` |
| `SPEAKING_BORDERLINE_BAND` | `0.05` | Flag band around thresholds for teacher review |
| `SPEAKING_WINDOW_SIZE` / `STEP` | `40` / `20` | Sliding word-window chunking for transcript embeddings |
| `LLM_JUDGE_PROVIDER` | `disabled` | Optional Pass-2 bulk judge (`openrouter` \| `groq` \| `disabled`) |
| `LLM_JUDGE_API_KEY` | secret | API key for the selected bulk LLM judge provider (set on both API & Scorer) |
| `LLM_JUDGE_MODEL` | `nvidia/nemotron-3.5-lightning:free` | Model ID (`openrouter`: `nvidia/nemotron-3.5-lightning:free`; `groq`: `openai/gpt-oss-20b`) |
| `LLM_JUDGE_AUTO_PASS2` | `false` | Opt-in flag to run single-answer Pass-2 LLM judge inside MiniLM worker (`false` keeps MiniLM 100% local) |

---

## 11. Testing & Verification Matrix

| Suite | Runner | Files | Coverage Focus |
|---|---|---|---|
| Lib Unit Tests | `pnpm test` (Vitest) | `shuffle.test.ts`, `time.test.ts`, `speech.test.ts` | Deterministic clustering PRNG, `FIXED_END`/`FULL_DURATION`, STT helpers |
| API Integration | `pnpm test` (Vitest) | `auth.test.ts`, `admin-exams.test.ts`, `questions.test.ts`, `student-exam.test.ts`, `results.test.ts`, `mail.test.ts` | RBAC, single-session eviction, Excel validation, scoring, mail queue |
| Speaking Phases 1–4 | `pnpm test` (Vitest) | `speaking-phase1.test.ts` .. `speaking-phase4.test.ts` | Audio upload, rubric parsing, MiniLM scoring, teacher review flow |
| End-to-End | Playwright | [`tests/e2e/exam-flow.test.ts`](file:///D:/projects/mocktest/tests/e2e/exam-flow.test.ts) | Full login -> launch -> take -> submit -> results flow |
| Load Test | k6 | [`tests/load/exam.k6.js`](file:///D:/projects/mocktest/tests/load/exam.k6.js) | Concurrent student simulation & latency checks |

```bash
pnpm typecheck      # Type-check all workspaces (@elite/*)
pnpm test           # Run Vitest unit & integration suite
pnpm build          # Build shared, api, student, and admin
```
