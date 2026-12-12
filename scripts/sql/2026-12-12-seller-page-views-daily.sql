-- vet402 2026-12-12 — /sellers/<host> の来訪を (UTC 日, host, 件数) だけで数える
-- （src/lib/site-events.ts）。site_events_daily の頁グループ集計は変えない。
--
-- なぜ: 売り手枠の払う口のあと、どの host の頁が開かれたかを日ごとに見る。
-- 公開の API や画面には出さない。
--
-- 保存するのは day / host / count だけ。IP・User-Agent の文字列・ハッシュ・cookie・識別子は保存しない。
-- host は売り手の一覧にあるものだけ（sellerHostIsListed）。一覧に無い文字列では行を増やさない。
--
-- 順序: どちらが先でも壊れない。表が無い間の書き込みは黙って捨てる（site-events の応答は変わらない）。
-- その間の来訪が数えられないだけ。保持は 400 日（src/lib/cron/log-retention.ts が消す）。
--
-- 追加のみ。Safe to re-run. 本番 DB は同一 Neon ホストの **vouch** database（neondb ではない）。
-- Apply with (オーナーが流す):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-12-seller-page-views-daily.sql
CREATE TABLE IF NOT EXISTS seller_page_views_daily (
  day   date   NOT NULL,
  host  text   NOT NULL,
  count bigint NOT NULL,
  CONSTRAINT seller_page_views_daily_pk PRIMARY KEY (day, host)
);
CREATE INDEX IF NOT EXISTS seller_page_views_daily_day_idx ON seller_page_views_daily (day);
