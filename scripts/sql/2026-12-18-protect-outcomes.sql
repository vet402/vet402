-- vet402 2026-12-18 — Protect bridge outcomes (frozen OrderOutcomeReport 2.0.0) and internal payer keys.
-- Apply: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-18-protect-outcomes.sql
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS protect_outcomes (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type                  text NOT NULL,
  idempotency_key       text NOT NULL,
  payment_info_hash     text NOT NULL,
  item_index            integer,
  batch_id              integer,
  lane                  text NOT NULL,
  chain                 text NOT NULL,
  token                 text NOT NULL,
  receiver              text NOT NULL,
  origin                text NOT NULL,
  amount                text NOT NULL,
  verdict               text NOT NULL,
  reason_codes          jsonb NOT NULL DEFAULT '[]'::jsonb,
  capture_tx_hash       text,
  void_tx_hash          text,
  decided_at            timestamptz NOT NULL,
  affiliated            boolean NOT NULL,
  key_id                text NOT NULL,
  signature             text NOT NULL,
  body_jcs              text NOT NULL,
  ingested_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT protect_outcomes_type_check CHECK (type = 'protect_outcome.v1'),
  CONSTRAINT protect_outcomes_verdict_check CHECK (verdict IN ('pass', 'fail')),
  CONSTRAINT protect_outcomes_lane_check CHECK (lane IN ('anvil', 'lite', 'full')),
  CONSTRAINT protect_outcomes_idempotency_key_uq UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS protect_outcomes_origin_decided_idx ON protect_outcomes (origin, decided_at DESC);
CREATE INDEX IF NOT EXISTS protect_outcomes_payment_info_hash_idx ON protect_outcomes (payment_info_hash);
CREATE INDEX IF NOT EXISTS protect_outcomes_receiver_decided_idx ON protect_outcomes (receiver, decided_at DESC);

CREATE TABLE IF NOT EXISTS protect_outcome_payers_internal (
  outcome_id            uuid NOT NULL REFERENCES protect_outcomes (id) ON DELETE CASCADE,
  payer_key             text NOT NULL,
  resolution            text NOT NULL,
  resolved_at           timestamptz,
  CONSTRAINT protect_outcome_payers_internal_outcome_uq UNIQUE (outcome_id),
  CONSTRAINT protect_outcome_payers_internal_resolution_check
    CHECK (resolution IN ('tier1_tx', 'tier2_batch_tx', 'tier3_logs', 'unresolved'))
);

CREATE INDEX IF NOT EXISTS protect_outcome_payers_internal_payer_key_idx
  ON protect_outcome_payers_internal (payer_key);

CREATE TABLE IF NOT EXISTS funnel_events (
  id            bigserial PRIMARY KEY,
  day           date NOT NULL,
  caller_hash   text NOT NULL,
  tool_name     text NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS funnel_events_day_caller_tool_idx
  ON funnel_events (day, caller_hash, tool_name, occurred_at DESC);