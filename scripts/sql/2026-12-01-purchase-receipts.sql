-- vet402 2026-12-01 — purchase_receipt.v1（A-L4）。L1 購入 1 行ごとの Ed25519 署名つき受領証。
--
-- Safe to re-run. Creates the table, its indexes and the append-only triggers. Runs in one transaction.
-- Until this is applied, the issuer (src/lib/receipts/purchase-receipt-store.ts) and the read routes see
-- undefined_table and do nothing: no receipt is issued, the daily ledger root keeps its current bytes.
--
-- Append-only: UPDATE and DELETE are refused. An INSERT whose issued_at is more than 10 minutes away from the
-- database clock is refused, so a receipt can never be dated into a UTC day whose root is already sealed
-- (the daily root for day D is sealed after D ends, from receipts with issued_at in D).
--
-- Apply with (owner approval first):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-01-purchase-receipts.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS purchase_receipts (
  receipt_sha256 text NOT NULL PRIMARY KEY,
  purchase_id uuid NOT NULL,
  state_sha256 text NOT NULL,
  issued_at timestamptz NOT NULL,
  receipt_jcs text NOT NULL,
  kid text NOT NULL,
  sig text NOT NULL,
  supersedes text
);

CREATE INDEX IF NOT EXISTS purchase_receipts_purchase_issued_idx ON purchase_receipts (purchase_id, issued_at);
CREATE INDEX IF NOT EXISTS purchase_receipts_issued_idx ON purchase_receipts (issued_at);
CREATE UNIQUE INDEX IF NOT EXISTS purchase_receipts_chain_uq ON purchase_receipts (purchase_id, coalesce(supersedes, ''));

CREATE OR REPLACE FUNCTION purchase_receipts_insert_clock() RETURNS trigger AS $$
BEGIN
  IF NEW.issued_at < now() - interval '10 minutes' OR NEW.issued_at > now() + interval '10 minutes' THEN
    RAISE EXCEPTION 'purchase_receipts.issued_at must be within 10 minutes of the database clock';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION purchase_receipts_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'purchase_receipts rows are immutable (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS purchase_receipts_insert_clock ON purchase_receipts;
CREATE TRIGGER purchase_receipts_insert_clock
  BEFORE INSERT ON purchase_receipts
  FOR EACH ROW EXECUTE FUNCTION purchase_receipts_insert_clock();

DROP TRIGGER IF EXISTS purchase_receipts_immutable ON purchase_receipts;
CREATE TRIGGER purchase_receipts_immutable
  BEFORE UPDATE OR DELETE ON purchase_receipts
  FOR EACH ROW EXECUTE FUNCTION purchase_receipts_immutable();

COMMIT;
