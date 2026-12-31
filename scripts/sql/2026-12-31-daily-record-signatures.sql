-- vet402 2026-12-31 — ML-DSA-65 daily ledger record signatures (append-only).
--
-- Safe to re-run. Until applied, signMissingDailyRecords is a no-op (missing table).
-- Apply with owner approval:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-31-daily-record-signatures.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS daily_record_signatures (
  day text NOT NULL,
  alg text NOT NULL,
  kid text NOT NULL,
  message text NOT NULL,
  signature text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, alg)
);

CREATE OR REPLACE FUNCTION daily_record_signatures_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'daily_record_signatures rows are immutable (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS daily_record_signatures_immutable ON daily_record_signatures;
CREATE TRIGGER daily_record_signatures_immutable
  BEFORE UPDATE OR DELETE ON daily_record_signatures
  FOR EACH ROW EXECUTE FUNCTION daily_record_signatures_immutable();

COMMIT;