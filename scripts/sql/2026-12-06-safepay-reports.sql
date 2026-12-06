-- vet402 2026-12-06 — safePay buyer reports (SAFE_PAY B4) and priority retest requests (SAFE_PAY C3, closed).
--
-- Safe to re-run. Runs in one transaction. NOT applied to production until the owner approves.
-- Until it is applied:
--   POST /api/v1/safepay/reports answers 503 not_accepting_yet and keeps nothing.
--   The seller page shows no buyer-report counts.
--   The priority retest queue reads nothing (it is also closed in code by PRIORITY_RETEST_PRICED = false).
--
-- safepay_reports keeps one row per transaction, only for a report whose EIP-712 receipt signature checked
-- and whose transaction was found on chain moving the receipt's amount from the payer to payTo.
-- It keeps no response body and no payer address. The seller page reads counts only.
--
-- Apply with (owner approval first):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-06-safepay-reports.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS safepay_reports (
  id bigserial PRIMARY KEY,
  network text NOT NULL,
  tx_hash text NOT NULL,
  host text NOT NULL,
  resource_url text NOT NULL,
  pay_to text NOT NULL,
  amount text NOT NULL,
  delivered boolean NOT NULL,
  response_status integer NOT NULL,
  receipt_sha256 text NOT NULL,
  verify_method text NOT NULL CHECK (verify_method IN ('ecdsa', 'erc1271')),
  chain_block text,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- One count per transaction, whoever sends it and however often.
CREATE UNIQUE INDEX IF NOT EXISTS safepay_reports_tx_uq ON safepay_reports (network, tx_hash);
CREATE INDEX IF NOT EXISTS safepay_reports_host_idx ON safepay_reports (host);

CREATE TABLE IF NOT EXISTS priority_retest_requests (
  id uuid PRIMARY KEY,
  url text NOT NULL,
  method text NOT NULL CHECK (method IN ('GET', 'POST')),
  host text NOT NULL,
  network text NOT NULL,
  pay_to text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  l0_due_at timestamptz NOT NULL,
  l1_due_at timestamptz NOT NULL,
  l0_done_at timestamptz,
  l1_done_at timestamptz,
  l1_purchase_id uuid,
  payment_ref text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'l0_done', 'done', 'expired', 'refused'))
);

CREATE INDEX IF NOT EXISTS priority_retest_requests_open_idx ON priority_retest_requests (status, l1_due_at);

COMMIT;
