## 2026-12-31 有料の口の値段を、一覧の道具が読める形で書く

- `docs/openapi.yaml`: `x-payment-info.protocols` を文字列からオブジェクトに変えた。x402scan の読み取り（`@agentcash/discovery` 1.7.5）は、文字列だと値段も支払い方式も落とす。Base の RWA（0.01 USD）、Pro の鍵なし（49 USD）、売り手プラン（29〜299 USD）にも書いた。
- `robots.txt`: `/api/v1/paid/check` と `/api/v1/paid/find` を、`*` と頼みで読む道具に開けた。一括の巡回と、billing・RWA の支払いは閉じたまま。
- `/api/v1/delivery/results.json`: `license`・`license_url`・`cite` を足した。
- 支払いの処理と 402 の中身は変えていない。
