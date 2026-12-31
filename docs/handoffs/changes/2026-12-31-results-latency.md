## 2026-12-31 週次の届いた率に応答時間・L2・最終購入日

- **何を**: 固定 30 日窓（delivery-results と同じ週次の端）で、ホスト行に `paid_latency_median_ms`（settled で latency_ms があるものだけの中央値と件数）、`l2_schema_match_count` / `l2_schema_compared_count`、`last_purchase_at` を足した。頁・`.md`・`GET /api/v1/delivery/results.json` は同じ読み。latency_ms は購入試行の開始から有料応答本文の読み取り終了まで（delivery-export と同じ定義）と頁に 1 文で書いた。
- **discovery**: `GET /discovery/search` と `/discovery/resources` の `extensions.vet402` に `last_delivered_l2_schema`（最後に届いた購入の l2_schema）を足した。既存欄は変えない。
- **順位**: 率による並び・20 回未満・80% 未満の名前伏せは変えない。時間と L2 は表に載せるだけ。
- **読み**: `delivery-results.ts` の host 集計 SQL、`last-delivered-l2-schema.ts` が discovery 用の endpoint 一括読み。
- **1/4 の週次回から**: `deliveryResultsPeriod` の窓のまま毎週月曜に進む。