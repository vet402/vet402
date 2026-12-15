-- vet402 2026-12-16 — 無料の鍵の月の枠の通知を、口座・月・段ごとに 1 行だけ残す（src/lib/api/quota-notice.ts）。
--
-- なぜ: 80% の通知（2,400 / 3,000）と、その月の最初の上限の 429（100%）を、口座ごとに 1 回だけ出し、
-- 週次の Pro の集計（src/lib/api/weekly-pro-meter.ts）で「通知を受けた口座」と
-- 「そのうち通知から 30 日以内に Pro を買った口座」（pro_usdc_grants）を段ごとに数える。
--
-- 保存するのは account_id・period（YYYY-MM）・level・notified_at だけ。IP・UA・鍵は保存しない。
-- 自動では消さない（owner_usage と同じく口座の使用の記録）。30 日の窓と週次の集計に足りる。
--
-- 順序: どちらが先でも壊れない。表が無い間は、1 回だけの印を ip_rate_limits の桶（40 日）で持ち、
-- 通知は今までどおり 1 回だけ出る。週次の集計の欄は not_applied になる（0 とは書かない）。
--
-- 追加のみ。Safe to re-run. 本番 DB は同一 Neon ホストの **vouch** database（neondb ではない）。
-- Apply with (オーナーが流す):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-16-quota-notices.sql
CREATE TABLE IF NOT EXISTS quota_notices (
  account_id  uuid        NOT NULL,
  period      text        NOT NULL,
  level       text        NOT NULL,
  notified_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quota_notices_pk PRIMARY KEY (account_id, period, level),
  CONSTRAINT quota_notices_level_check CHECK (level IN ('quota80', 'quota100'))
);
CREATE INDEX IF NOT EXISTS quota_notices_notified_idx ON quota_notices (notified_at);
