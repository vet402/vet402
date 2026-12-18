-- Human-in-the-loop payment approval for MCP agents (2026-12-18). Create only.
-- Apply by owner on production before enabling writes; tests use TEST_DATABASE_URL.

CREATE TABLE IF NOT EXISTS payment_approval_requests (
  id text PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending',
  listing_url text NOT NULL,
  method text NOT NULL,
  network text NOT NULL,
  asset text NOT NULL,
  amount text NOT NULL,
  pay_to text NOT NULL,
  resource jsonb,
  accepted jsonb NOT NULL,
  x402_version smallint NOT NULL,
  recommendation text,
  check_as_of timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  rejected_at timestamptz,
  payer_address text,
  payment_header_name text,
  payment_header_value text,
  header_clear_at timestamptz,
  agent_purpose text,
  retrieval_token_sha256 text,
  eip3009_nonce text,
  action_token_sha256 text,
  CONSTRAINT payment_approval_requests_status_check
    CHECK (status IN ('pending', 'approved', 'expired', 'rejected')),
  CONSTRAINT payment_approval_requests_method_check
    CHECK (method IN ('GET', 'POST')),
  CONSTRAINT payment_approval_requests_x402_version_check
    CHECK (x402_version IN (1, 2))
);

CREATE INDEX IF NOT EXISTS payment_approval_requests_expires_idx
  ON payment_approval_requests (expires_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS payment_approval_requests_header_clear_idx
  ON payment_approval_requests (header_clear_at)
  WHERE status = 'approved' AND payment_header_value IS NOT NULL;

ALTER TABLE payment_approval_requests ADD COLUMN IF NOT EXISTS agent_purpose text;
ALTER TABLE payment_approval_requests ADD COLUMN IF NOT EXISTS retrieval_token_sha256 text;
ALTER TABLE payment_approval_requests ADD COLUMN IF NOT EXISTS eip3009_nonce text;
ALTER TABLE payment_approval_requests ADD COLUMN IF NOT EXISTS action_token_sha256 text;