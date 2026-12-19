-- vet402 2026-12-19 — Protect declaration.v2 registrations (P2-1, PLAN 2.1.0 candidate).
-- Apply: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-19-protect-declarations.sql
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS protect_declaration_registrations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type              text NOT NULL,
  idempotency_key   text NOT NULL,
  origin            text NOT NULL,
  declaration_hash  text NOT NULL,
  acceptance        jsonb NOT NULL,
  json_schema       jsonb NOT NULL,
  key_id            text NOT NULL,
  signature         text NOT NULL,
  body_jcs          text NOT NULL,
  ingested_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT protect_declaration_registrations_type_check
    CHECK (type = 'protect_declaration_registration.v1'),
  CONSTRAINT protect_declaration_registrations_idempotency_key_uq UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS protect_declaration_registrations_origin_hash_idx
  ON protect_declaration_registrations (origin, declaration_hash, ingested_at DESC);