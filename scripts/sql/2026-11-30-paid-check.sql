-- Paid check: MPP Solana signature replay guard and overage revenue ledger (2026-11-30).
-- Apply by owner on production; tests use TEST_DATABASE_URL.

CREATE TABLE IF NOT EXISTS mpp_used_signatures (
  signature text PRIMARY KEY,
  used_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS x402_overage_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settled_at timestamptz NOT NULL DEFAULT now(),
  network text NOT NULL,
  rail text NOT NULL,
  payer text,
  amount_atomic text NOT NULL,
  tx text NOT NULL UNIQUE,
  route text NOT NULL,
  is_own_wallet boolean NOT NULL DEFAULT false
);