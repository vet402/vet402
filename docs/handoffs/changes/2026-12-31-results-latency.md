## 2026-12-31 週次の届いた率に応答時間・L2・最終購入日

- **何を**: 固定 30 日窓（delivery-results と同じ週次の端）で、ホスト行に `paid_latency_median_ms`（settled で latency_ms があるものだけの中央値と件数）、`l2_schema_match_count` / `l2_schema_compared_count`、`last_purchase_at` を足した。頁・`.md`・`GET /api/v1/delivery/results.json` は同じ読み。頁と Markdown の注は次の1文である。Median paid latency_ms is the median over settled purchases with a recorded latency_ms in the fixed 30-day window, measured from the start of the purchase attempt to the end of reading the paid response body, or to the point where vet402 stopped reading past its size cap.
- **discovery**: `GET /discovery/search` と `/discovery/resources` の `extensions.vet402` に `last_delivered_l2_schema`（`last_delivered_at` と同じ購入行の l2_schema）を足した。既存欄は変えない。`readLastDeliveredL2SchemaForEndpoints` は find と同じミリ秒 ISO で `attempted_at` を照合する。
- **大きさ**: 1件の `last_delivered_l2_schema: "match"` の増分は 40 バイト未満（discovery-api の試験）。**速さ**: 適格 N=2000 件の resources 列構築は L2 のクエリ1回で、変更前 42 ms、変更後 30 ms（手元 pg `cur_l2_bench`、各20回の中央値）。search の `finishDiscoverySearchFromFindBody` も L2 のクエリ1回。変更前 18 ms、変更後 15 ms。
- **順位**: 率による並び・20 回未満・80% 未満の名前伏せは変えない。時間と L2 は表に載せるだけ。
- **読み**: `delivery-results.ts` の host 集計 SQL、`last-delivered-l2-schema.ts` が discovery 用の endpoint 一括読み。
- **1/4 の週次回から**: `deliveryResultsPeriod` の窓のまま毎週月曜に進む。