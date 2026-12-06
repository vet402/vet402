-- vet402 2026-12-07 — 鍵つき・有料の呼び出しも、鍵なしと同じ client の名前で日次に数える
-- （src/lib/api/client-usage-keyed.ts・週の表は GET /api/v1/usage/weekly）。
--
-- 3 つの表を足すだけ。既存の表・列は変えない。
--   client_usage_keyed_daily … 有効な鍵で 200 を返した呼び出し (UTC 日, client, ルート, 件数)
--   api_key_entry            … 鍵ごとの入口。記録を始めた後の最初の鍵つきの呼び出しの client と日（1 鍵 1 行）
--   client_usage_paid_daily  … x402 / MPP で払われて答えた呼び出し (UTC 日, client, ルート, rail, 件数, 額)
-- 保存するのは決まった client の名前・件数・額・鍵の内部 id（api_key_entry のみ）だけ。
-- UA の生の文字列・IP・URL・クエリ・鍵の値・鍵のハッシュの列は無い。
--
-- 順序: どちらが先でも壊れない。表が無い間の書き込みは失敗をログへ出して捨てる（応答は変わらない）。
-- 表が無い間、/api/v1/usage/weekly は 503 not_applied を返す。
--
-- 追加のみ。Safe to re-run. 本番 DB は同一 Neon ホストの **vouch** database（neondb ではない）。
-- Apply with (オーナー承認の後):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-07-client-usage-keyed-paid.sql
CREATE TABLE IF NOT EXISTS client_usage_keyed_daily (
  day    date   NOT NULL,
  client text   NOT NULL,
  route  text   NOT NULL,
  count  bigint NOT NULL,
  CONSTRAINT client_usage_keyed_daily_pk PRIMARY KEY (day, client, route)
);

CREATE TABLE IF NOT EXISTS api_key_entry (
  api_key_id uuid NOT NULL,
  client     text NOT NULL,
  route      text NOT NULL,
  first_day  date NOT NULL,
  CONSTRAINT api_key_entry_pk PRIMARY KEY (api_key_id)
);
CREATE INDEX IF NOT EXISTS api_key_entry_first_day_idx ON api_key_entry (first_day);

CREATE TABLE IF NOT EXISTS client_usage_paid_daily (
  day           date    NOT NULL,
  client        text    NOT NULL,
  route         text    NOT NULL,
  rail          text    NOT NULL,
  count         bigint  NOT NULL,
  amount_atomic numeric NOT NULL DEFAULT 0,
  CONSTRAINT client_usage_paid_daily_pk PRIMARY KEY (day, client, route, rail)
);
