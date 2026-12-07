-- 鍵なしの呼び出しのうち client が browser のものの、呼んだ頁のホスト名の日次件数（src/lib/api/client-referer.ts）。
-- 2026-12-07 Takeshi 承認「記録する」。加算的。本番へは psql -v ON_ERROR_STOP=1 -f で流す（先に select current_database() = vouch）。
CREATE TABLE IF NOT EXISTS client_referer_daily (
  day date NOT NULL,
  route text NOT NULL,
  referer_host text NOT NULL,
  count int NOT NULL,
  PRIMARY KEY (day, route, referer_host)
);
