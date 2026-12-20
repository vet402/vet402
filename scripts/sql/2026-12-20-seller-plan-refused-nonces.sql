-- Browser seller-plan: nonces refused with charged:false must not settle on any later POST.
-- Additive only. No foreign keys (standalone replay guard).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-20-seller-plan-refused-nonces.sql

CREATE TABLE IF NOT EXISTS seller_plan_browser_refused_nonces (
  network text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  refused_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, payer, nonce),
  CONSTRAINT seller_plan_browser_refused_nonces_nonce_check CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT seller_plan_browser_refused_nonces_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$')
);