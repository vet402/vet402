-- Seller-plan proofs: bind the well-known token hash (2026-12-20).
-- Additive only. Apply before deploying code that writes seller_plan_proofs.token_hash.
-- Dated files already applied on a database are not re-run, so this forward file carries the column.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-20-seller-plan-proof-token-hash.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE seller_plan_proofs ADD COLUMN IF NOT EXISTS token_hash text;

COMMIT;
