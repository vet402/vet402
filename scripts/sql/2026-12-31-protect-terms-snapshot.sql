-- vet402 2026-12-31 — Protect seller terms snapshot (S14 A2). One row (id = 1).
-- Apply: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-31-protect-terms-snapshot.sql
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS protect_terms_snapshot (
  id                integer PRIMARY KEY DEFAULT 1,
  schema_version    integer NOT NULL DEFAULT 1,
  accepting_new     boolean NOT NULL DEFAULT false,
  as_of             bigint,
  valid_until       bigint,
  items             jsonb NOT NULL DEFAULT '[]'::jsonb,
  origin_trust      jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_fetch_at    timestamptz,
  last_success_at   timestamptz,
  fail_streak       integer NOT NULL DEFAULT 0,
  dropped_counts    jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_sent_at     timestamptz,
  CONSTRAINT protect_terms_snapshot_singleton CHECK (id = 1)
);

INSERT INTO protect_terms_snapshot (id) VALUES (1) ON CONFLICT (id) DO NOTHING;