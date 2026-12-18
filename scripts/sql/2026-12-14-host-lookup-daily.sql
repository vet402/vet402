-- vet402 2026-12-14 — 調べられた先の host ごとに (UTC 日, host, 呼び手の種類, 件数) だけを足す表
-- （src/lib/api/host-lookup.ts）。既存の表は変えない。
--
-- なぜ: 売り手に「あなたの host は今週 N 回調べられた」と書けるようにする。
-- 数える口: /api/v1/check・/check の頁・/api/v1/decision・/api/v1/resources/{id}/decision・MCP の url を受ける道具。
-- 答えを返した呼び出しだけ。応答・402・課金・上限の数え方は変えない。
--
-- 保存するのは day / host / caller_kind / count だけ。IP・その hash・URL のパス・クエリ・鍵 id・user_id は保存しない。
-- caller_kind は self-monitor・keyed・mcp・crawler・site・browser・other のどれか。
--
-- 順序: どちらが先でも壊れない。表が無い間の書き込みは黙って捨てる（応答は変わらない）。その間の件数が残らないだけ。
--
-- 追加のみ。Safe to re-run. 本番 DB は同一 Neon ホストの **vouch** database（neondb ではない）。
-- Apply with (オーナーが流す):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-14-host-lookup-daily.sql
--
-- 読み方の例（crawler と self-monitor を外した、直近 7 日の host ごとの数）:
--   SELECT host, sum(count) AS lookups FROM host_lookup_daily
--   WHERE day >= (now() AT TIME ZONE 'UTC')::date - 6 AND caller_kind NOT IN ('crawler', 'self-monitor')
--   GROUP BY host ORDER BY lookups DESC;
CREATE TABLE IF NOT EXISTS host_lookup_daily (
  day         date   NOT NULL,
  host        text   NOT NULL,
  caller_kind text   NOT NULL,
  count       bigint NOT NULL,
  CONSTRAINT host_lookup_daily_pk PRIMARY KEY (day, host, caller_kind)
);
CREATE INDEX IF NOT EXISTS host_lookup_daily_host_day_idx ON host_lookup_daily (host, day);
