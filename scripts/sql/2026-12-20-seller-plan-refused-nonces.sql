-- Browser seller-plan: unused nonces refused as already paid (2026-12-20).
-- Additive only. Do not apply to production from this change.
-- A recorded nonce is never settled on any later POST, with or without the browser header.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-20-seller-plan-refused-nonces.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS seller_plan_browser_refused_nonces (
  network text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  host text NOT NULL,
  refused_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, payer, nonce),
  CONSTRAINT seller_plan_browser_refused_nonces_network_check CHECK (network = 'eip155:8453'),
  CONSTRAINT seller_plan_browser_refused_nonces_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT seller_plan_browser_refused_nonces_nonce_check CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT seller_plan_browser_refused_nonces_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  )
);

COMMIT;
