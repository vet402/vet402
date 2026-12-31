-- vet402 2026-12-30 — 同意した鍵の Celo 判定を 1 件ずつ残す（decision_log_entries）。
--
-- コードより先に流す。追加だけで、何度流しても同じ。
-- 形は hook_usage_daily に揃える。
--
-- Apply with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-30-decision-log.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS decision_log_consents (
  api_key_id uuid NOT NULL,
  chain text NOT NULL,
  consented_at timestamptz NOT NULL,
  evidence_url text NOT NULL,
  CONSTRAINT decision_log_consents_pk PRIMARY KEY (api_key_id),
  CONSTRAINT decision_log_consents_chain_check CHECK (chain = 'eip155:42220')
);

CREATE TABLE IF NOT EXISTS decision_log_entries (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  decided_at timestamptz NOT NULL,
  api_key_id uuid NOT NULL,
  key_hash text NOT NULL,
  chain text NOT NULL,
  seller_url text NOT NULL,
  pay_to text,
  verdict text NOT NULL,
  entry text NOT NULL,
  tx_hash text,
  CONSTRAINT decision_log_entries_pk PRIMARY KEY (id),
  CONSTRAINT decision_log_entries_chain_check CHECK (chain = 'eip155:42220'),
  CONSTRAINT decision_log_entries_verdict_check CHECK (verdict IN ('ALLOW', 'WARN', 'BLOCK')),
  CONSTRAINT decision_log_entries_entry_check
    CHECK (entry IN ('check', 'decision', 'resource_decision', 'batch', 'presign')),
  CONSTRAINT decision_log_entries_consent_fk
    FOREIGN KEY (api_key_id) REFERENCES decision_log_consents (api_key_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS decision_log_entries_api_key_decided_idx
  ON decision_log_entries (api_key_id, decided_at);

CREATE INDEX IF NOT EXISTS decision_log_entries_decided_at_idx
  ON decision_log_entries (decided_at);

COMMIT;

-- 既に表がある DB にも外部キーを足す（何度流しても同じ）。
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $declog_fk$
BEGIN
  IF to_regclass('public.decision_log_entries') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint WHERE conname = 'decision_log_entries_consent_fk'
     ) THEN
    DELETE FROM decision_log_entries e
     WHERE NOT EXISTS (
       SELECT 1 FROM decision_log_consents c WHERE c.api_key_id = e.api_key_id
     );
    ALTER TABLE decision_log_entries
      ADD CONSTRAINT decision_log_entries_consent_fk
      FOREIGN KEY (api_key_id) REFERENCES decision_log_consents (api_key_id) ON DELETE CASCADE;
  END IF;
END
$declog_fk$;
COMMIT;