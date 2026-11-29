-- WO-8 demand interviews: anonymous written answers (2026-11-30). Create only.
-- Apply by owner on production before RESEARCH_INTAKE=1; tests use TEST_DATABASE_URL.

CREATE TABLE IF NOT EXISTS research_intake_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answers jsonb NOT NULL,
  quote_ok boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
