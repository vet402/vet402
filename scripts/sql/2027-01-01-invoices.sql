-- 2027-01-01 S7-1: 店の請求 invoices と payment_authorizations の product / binding_kind に invoice を足す。
-- 順序: 2026-11-30-paid-check.sql → 2026-12-11-ledger-payment-key.sql → 2026-12-11-payment-core.sql の後。
-- 何度流しても同じ。本番はオーナー承認のあと:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2027-01-01-invoices.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY,
  seller_id uuid NOT NULL,
  network text NOT NULL,
  asset text NOT NULL CONSTRAINT invoices_asset_lower CHECK (asset = lower(asset)),
  pay_to text NOT NULL CONSTRAINT invoices_pay_to_lower CHECK (pay_to = lower(pay_to)),
  amount_atomic numeric(78, 0) NOT NULL CONSTRAINT invoices_amount_check CHECK (amount_atomic > 0),
  expires_at timestamptz NOT NULL,
  status text NOT NULL CONSTRAINT invoices_status_check
    CHECK (status IN ('draft', 'open', 'settling', 'paid', 'expired', 'cancelled')),
  bound_payment_key text,
  paid_tx text,
  paid_payer text,
  offer_kid text,
  merchant_text text NOT NULL DEFAULT '' CONSTRAINT invoices_merchant_text_len CHECK (char_length(merchant_text) <= 2000),
  refund_tx text,
  cancel_reason text CONSTRAINT invoices_cancel_reason_check
    CHECK (cancel_reason IS NULL OR cancel_reason IN ('seller', 'wallet_blocked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  paid_at timestamptz,
  cancelled_at timestamptz,
  CONSTRAINT invoices_paid_fields_check CHECK (
    (status = 'paid') = (paid_tx IS NOT NULL AND paid_payer IS NOT NULL AND bound_payment_key IS NOT NULL)
  ),
  CONSTRAINT invoices_open_no_bound_key CHECK (status <> 'open' OR bound_payment_key IS NULL),
  CONSTRAINT invoices_settling_has_bound_key CHECK (status <> 'settling' OR bound_payment_key IS NOT NULL),
  CONSTRAINT invoices_cancelled_at_check CHECK (
    (status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS invoices_bound_payment_key_uq
  ON invoices (bound_payment_key)
  WHERE bound_payment_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS invoices_seller_status_expires_idx
  ON invoices (seller_id, status, expires_at);

-- draft 以外は pay_to・額・asset・network・expires_at を変えない
CREATE OR REPLACE FUNCTION invoices_immutable_after_draft() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NEW.network IS DISTINCT FROM OLD.network
       OR NEW.asset IS DISTINCT FROM OLD.asset
       OR NEW.pay_to IS DISTINCT FROM OLD.pay_to
       OR NEW.amount_atomic IS DISTINCT FROM OLD.amount_atomic
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
      RAISE EXCEPTION 'invoices: pay fields are fixed after draft';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS invoices_immutable_after_draft ON invoices;
CREATE TRIGGER invoices_immutable_after_draft
  BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoices_immutable_after_draft();

ALTER TABLE payment_authorizations DROP CONSTRAINT IF EXISTS payment_authorizations_product_check;
ALTER TABLE payment_authorizations
  ADD CONSTRAINT payment_authorizations_product_check
  CHECK (product IN ('paid_check', 'pro_usdc', 'paid_find', 'invoice'));

ALTER TABLE payment_authorizations DROP CONSTRAINT IF EXISTS payment_authorizations_binding_kind_check;
ALTER TABLE payment_authorizations
  ADD CONSTRAINT payment_authorizations_binding_kind_check
  CHECK (binding_kind IN ('target', 'account', 'invoice'));

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_cancel_reason_check;
ALTER TABLE invoices
  ADD CONSTRAINT invoices_cancel_reason_check
  CHECK (cancel_reason IS NULL OR cancel_reason IN ('seller', 'wallet_blocked'));

CREATE TABLE IF NOT EXISTS invoice_sweep_marks (
  payment_key text PRIMARY KEY,
  last_sweep_at timestamptz NOT NULL,
  terminal_payment_seen_at timestamptz
);

ALTER TABLE invoices DROP COLUMN IF EXISTS last_sweep_at;

COMMIT;