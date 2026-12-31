## 2026-12-31 週次の届いた率（/delivery/results）

- **何を**: 固定 30 日窓（直近月曜 00:00 UTC を終端・週 1 回だけ進む）で、売り手ホストごとの払った試み・届いた数・率を載せる英語頁 `/delivery/results`、鏡 `.md`、鍵なし JSON `GET /api/v1/delivery/results.json`。20 回未満のホストは表に入れず合計だけ、20 回以上で率が 80%（find の下限と同じ値）未満のホストは名前を出さず件数だけ（`hosts_below_named_rate`。原因が vet402 の側かを確かめ終えていないため）。
- **読み**: `src/lib/delivery/delivery-results.ts` の `readDeliveryResults` が 1 本。母集団と届いた判定は observatory state と sellers-feed と同じ SQL 述語。率は `deliveredRates` の `deliveredOfAttemptsPct`（`ratio-pct1-v2`）。
- **キャッシュ**: 他の公開読み取り頁と同じ `unstable_cache`（300 秒）。API ルートは毎回 DB を読む。
- **触った公開面の登録**: `/docs/api`、openapi、llms.txt、sitemap、front-door 一覧（sellers.json と同じ 1 件追加）。
