import { sql, directSql } from './client.js';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  roll_no text UNIQUE NOT NULL,
  name text NOT NULL,
  email text,
  batch text,
  password_hash text NOT NULL,
  must_change_password boolean DEFAULT false,
  active boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_type text NOT NULL CHECK (user_type IN ('student','admin')),
  user_id uuid NOT NULL,
  created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked boolean DEFAULT false
);
CREATE INDEX IF NOT EXISTS sessions_user_type_user_id_idx ON sessions (user_type, user_id);

CREATE TABLE IF NOT EXISTS exams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  subject text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','live','ended')),
  scheduled_start timestamptz,
  auto_start boolean DEFAULT false,
  started_at timestamptz,
  ended_at timestamptz,
  duration_minutes int NOT NULL DEFAULT 60,
  extra_minutes int NOT NULL DEFAULT 0,
  join_policy text NOT NULL DEFAULT 'FIXED_END' CHECK (join_policy IN ('FIXED_END','FULL_DURATION')),
  late_join_cutoff_minutes int,
  hard_close_at timestamptz,
  questions_per_student int NOT NULL DEFAULT 0,
  shuffle_questions boolean DEFAULT true,
  shuffle_options boolean DEFAULT true,
  negative_marking boolean DEFAULT false,
  batch_filter text,
  assignment_marks numeric DEFAULT 0,
  assignment_max numeric DEFAULT 0,
  exam_max numeric DEFAULT 100,
  pass_total numeric DEFAULT 40,
  pass_assignment_min numeric DEFAULT 0,
  pass_exam_min numeric DEFAULT 40,
  strong_threshold numeric DEFAULT 70,
  weak_threshold numeric DEFAULT 50,
  grade_tiers jsonb DEFAULT '[{"min":90,"label":"Distinction"},{"min":75,"label":"First Class"},{"min":60,"label":"Merit"},{"min":40,"label":"Pass"}]',
  results_published boolean DEFAULT false,
  scoring_active boolean DEFAULT false,
  require_safe_browser boolean DEFAULT true,
  source_filename text,
  parent_exam_id uuid REFERENCES exams(id),
  instance_number integer DEFAULT 1,
  created_by uuid REFERENCES admins(id),
  created_at timestamptz DEFAULT now()
);

-- Transition legacy DBs: remove global questions / subjects / import_batches tables
-- and move MCQ storage directly onto exam_questions (scoped per exam).
DO $$
BEGIN
  -- Add new columns on exams if missing
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'exams' AND column_name = 'subject'
  ) THEN
    ALTER TABLE exams ADD COLUMN subject text;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'exams' AND column_name = 'source_filename'
  ) THEN
    ALTER TABLE exams ADD COLUMN source_filename text;
  END IF;

  -- Drop legacy subject_id column on exams if it exists
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'exams' AND column_name = 'subject_id'
  ) THEN
    ALTER TABLE exams DROP COLUMN subject_id CASCADE;
  END IF;

  -- If legacy exam_questions (join table without body_md) exists, replace it
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'exam_questions'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'exam_questions' AND column_name = 'body_md'
  ) THEN
    DROP TABLE IF EXISTS answers CASCADE;
    DROP TABLE IF EXISTS exam_questions CASCADE;
  END IF;

  -- Drop legacy global tables
  DROP TABLE IF EXISTS import_batches CASCADE;
  DROP TABLE IF EXISTS questions CASCADE;
  DROP TABLE IF EXISTS subjects CASCADE;
END $$;

CREATE TABLE IF NOT EXISTS exam_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  topic text NOT NULL DEFAULT 'General',
  subtopic text,
  group_id text,
  paragraph text,
  concept text,
  set_name text,
  body_md text NOT NULL,
  code_snippet text,
  code_lang text DEFAULT 'python',
  type text NOT NULL DEFAULT 'mcq' CHECK (type IN ('mcq','speak','choose_explain','typing')),
  explain_on char(1) CHECK (explain_on IN ('a','b','c','d')),
  prep_seconds int DEFAULT 30,
  speak_seconds int DEFAULT 120,
  key_points jsonb,
  option_a text,
  option_b text,
  option_c text,
  option_d text,
  correct char(1) CHECK (correct IN ('a','b','c','d')),
  marks numeric DEFAULT 1,
  negative numeric DEFAULT 0,
  explanation_md text,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exam_questions_exam_id_idx ON exam_questions (exam_id);
CREATE INDEX IF NOT EXISTS exam_questions_exam_topic_idx ON exam_questions (exam_id, topic);
CREATE INDEX IF NOT EXISTS exam_questions_group_idx ON exam_questions (group_id);

CREATE TABLE IF NOT EXISTS attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES students(id),
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted','auto_submitted')),
  started_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,
  submitted_at timestamptz,
  seed bigint NOT NULL,
  question_order jsonb NOT NULL,
  tab_switches int DEFAULT 0,
  security_violations int DEFAULT 0,
  is_safe_browser boolean DEFAULT true,
  client_meta jsonb,
  UNIQUE (exam_id, student_id)
);
CREATE INDEX IF NOT EXISTS attempts_exam_status_idx ON attempts (exam_id, status);

CREATE TABLE IF NOT EXISTS answers (
  attempt_id uuid REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid REFERENCES exam_questions(id) ON DELETE CASCADE,
  chosen char(1) CHECK (chosen IN ('a','b','c','d')),
  saved_at timestamptz DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS spoken_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES exam_questions(id) ON DELETE CASCADE,
  transcript text DEFAULT '',
  audio_key text,
  duration_ms int,
  stt_error text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','review','final','failed')),
  tries int NOT NULL DEFAULT 0,
  locked_at timestamptz,
  point_results jsonb,
  suggested_score numeric,
  final_score numeric,
  reviewed_by text,
  reviewed_at timestamptz,
  saved_at timestamptz DEFAULT now(),
  UNIQUE (attempt_id, question_id)
);
CREATE INDEX IF NOT EXISTS spoken_answers_status_idx ON spoken_answers (status);
CREATE INDEX IF NOT EXISTS spoken_answers_attempt_id_idx ON spoken_answers (attempt_id);

CREATE TABLE IF NOT EXISTS results (
  attempt_id uuid PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES students(id),
  correct_count int, wrong_count int, unanswered_count int,
  raw_score numeric, max_raw numeric,
  exam_scaled numeric, assignment_marks numeric, total numeric,
  passed boolean, grade_label text,
  status text NOT NULL DEFAULT 'final' CHECK (status IN ('pending_review','final')),
  computed_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS topic_scores (
  attempt_id uuid REFERENCES attempts(id) ON DELETE CASCADE,
  topic text NOT NULL,
  subtopic text NOT NULL DEFAULT '',
  correct int, total int, pct numeric,
  level text CHECK (level IN ('strong','average','weak')),
  PRIMARY KEY (attempt_id, topic, subtopic)
);

CREATE TABLE IF NOT EXISTS mail_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES students(id),
  to_email text NOT NULL,
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  tries int DEFAULT 0,
  last_error text,
  created_at timestamptz DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (exam_id, student_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  actor text, action text, details jsonb, at timestamptz DEFAULT now()
);

ALTER TABLE exams ADD COLUMN IF NOT EXISTS parent_exam_id uuid REFERENCES exams(id);
ALTER TABLE exams ADD COLUMN IF NOT EXISTS instance_number integer DEFAULT 1;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS require_safe_browser boolean DEFAULT true;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS source_filename text;
ALTER TABLE exams ADD COLUMN IF NOT EXISTS scoring_active boolean DEFAULT false;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS is_safe_browser boolean DEFAULT true;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS security_violations integer DEFAULT 0;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS client_meta jsonb;

-- Speaking exams idempotent column additions & NOT NULL relaxations
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS type text NOT NULL DEFAULT 'mcq';
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS explain_on char(1);
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS prep_seconds int DEFAULT 30;
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS speak_seconds int DEFAULT 120;
ALTER TABLE exam_questions ADD COLUMN IF NOT EXISTS key_points jsonb;
ALTER TABLE exam_questions ALTER COLUMN option_a DROP NOT NULL;
ALTER TABLE exam_questions ALTER COLUMN option_b DROP NOT NULL;
ALTER TABLE exam_questions ALTER COLUMN option_c DROP NOT NULL;
ALTER TABLE exam_questions ALTER COLUMN option_d DROP NOT NULL;
ALTER TABLE exam_questions ALTER COLUMN correct DROP NOT NULL;
ALTER TABLE results ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'final';

-- Upgrade plan: original vs edited speaking transcripts + typing answers table
ALTER TABLE exam_questions DROP CONSTRAINT IF EXISTS exam_questions_type_check;
ALTER TABLE exam_questions ADD CONSTRAINT exam_questions_type_check CHECK (type IN ('mcq','speak','choose_explain','typing'));
ALTER TABLE spoken_answers ADD COLUMN IF NOT EXISTS original_transcript text;
ALTER TABLE spoken_answers ADD COLUMN IF NOT EXISTS edited_transcript text;
ALTER TABLE spoken_answers ADD COLUMN IF NOT EXISTS teacher_note text;

CREATE TABLE IF NOT EXISTS typing_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES exam_questions(id) ON DELETE CASCADE,
  typed_text text NOT NULL DEFAULT '',
  duration_ms int NOT NULL DEFAULT 0,
  backspace_count int NOT NULL DEFAULT 0,
  wpm numeric NOT NULL DEFAULT 0,
  accuracy_pct numeric NOT NULL DEFAULT 0,
  mistakes jsonb DEFAULT '[]',
  saved_at timestamptz DEFAULT now(),
  UNIQUE (attempt_id, question_id)
);
CREATE INDEX IF NOT EXISTS typing_answers_attempt_id_idx ON typing_answers (attempt_id);
`;

export async function migrate() {
  console.log('Running database migrations...');
  const migrator = directSql || sql;
  if (typeof (migrator as any).exec === 'function') {
    await (migrator as any).exec(SCHEMA_SQL);
  } else if (typeof (migrator as any).query === 'function') {
    await (migrator as any).query(SCHEMA_SQL);
  } else {
    await (migrator as any).unsafe(SCHEMA_SQL);
  }
  console.log('Database migrations completed successfully.');
}

if (process.argv[1]?.endsWith('migrate.ts') || process.argv[1]?.endsWith('migrate.js')) {
  migrate().then(() => {
    process.exit(0);
  }).catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
