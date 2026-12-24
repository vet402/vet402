-- vet402 2026-12-24 — 鍵ありの支払い前 hook（presign）の件数を、日・鍵・チェーンで数える。
--
-- 本番の vouch DB には流さない（開発・試験用）。Safe to re-run.
-- 形は decision_usage_daily に揃える。api_usage とは別。
--
-- Apply with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-24-hook-usage-daily.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS hook_usage_daily (
  day date NOT NULL,
  api_key_id uuid NOT NULL,
  chain text NOT NULL,
  count bigint NOT NULL,
  relation_snapshot text,
  owner_snapshot uuid,
  CONSTRAINT hook_usage_daily_pk PRIMARY KEY (day, api_key_id, chain),
  CONSTRAINT hook_usage_daily_relation_snapshot_check
    CHECK (relation_snapshot IS NULL OR relation_snapshot IN ('self', 'related', 'external', 'prezenti_grantee'))
);

ALTER TABLE hook_usage_daily
  ADD COLUMN IF NOT EXISTS relation_snapshot text;
ALTER TABLE hook_usage_daily
  ADD COLUMN IF NOT EXISTS owner_snapshot uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'hook_usage_daily_relation_snapshot_check'
      AND conrelid = 'hook_usage_daily'::regclass
  ) THEN
    ALTER TABLE hook_usage_daily
      ADD CONSTRAINT hook_usage_daily_relation_snapshot_check
      CHECK (relation_snapshot IS NULL OR relation_snapshot IN ('self', 'related', 'external', 'prezenti_grantee'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS hook_usage_daily_chain_day_idx
  ON hook_usage_daily (chain, day);

ALTER TABLE decision_usage_monthly_published
  ADD COLUMN IF NOT EXISTS hook_calls bigint NOT NULL DEFAULT 0;

COMMIT;