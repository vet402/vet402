-- vet402 2026-12-01 — blind L1 purchases (Integrity 1.3 PR1). Additive only.
-- Apply with owner approval:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-01-blind-purchases.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_until timestamptz NULL;
ALTER TABLE x402_l1_purchases ADD COLUMN IF NOT EXISTS blind_salt text NULL;

ALTER TABLE x402_endpoints ADD COLUMN IF NOT EXISTS automated_access_prohibited boolean NOT NULL DEFAULT false;

COMMIT;