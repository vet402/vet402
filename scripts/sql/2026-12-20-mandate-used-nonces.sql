-- vet402 2026-12-20 — P3-1 mandate.v1 used nonces (replay defense).
-- Apply by hand after review. Do not apply to production from this change.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS mandate_used_nonces (
  chain_id    text NOT NULL,
  nonce       text NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, nonce)
);
