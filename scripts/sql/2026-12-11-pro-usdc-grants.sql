-- Pro USDC 30-day grant ledger (S5). Run after scripts/sql/2026-12-11-payment-core.sql
-- (payment_authorizations with product pro_usdc must exist first).
-- Safe to run more than once. Do not change payTo, asset, or network here.

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pro_until timestamptz;

CREATE TABLE IF NOT EXISTS pro_usdc_grants (
  payment_key text NOT NULL CONSTRAINT pro_usdc_grants_pkey PRIMARY KEY,
  account_id uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  period_end timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS pro_usdc_grants_account_idx ON pro_usdc_grants (account_id, granted_at DESC);

COMMIT;