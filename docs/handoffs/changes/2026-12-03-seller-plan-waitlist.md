## 2026-12-03 売り手枠とリスクデータの予約

- **何を**: `POST /api/v1/waitlist` の interest に `seller_plan` と `risk_data` を足し、任意の出品ホストを note の先頭行 `host=<hostname>` として保存する。`/sellers/plan` と `/data/risk` で予約を受け、`/sellers/[host]`・`/x402/sellers/[host]`・`/pricing` から売り手枠へつなぐ。決済の口は足していない。
- **なぜ**: 払う意思を数える。お金は受け取らない。ホストは列を足さずに集計できる形にする（本番 DB は触らない）。
- **影響**: 既存の interest（premium_data / design_partner / other）はそのまま。ホスト付きの行は note が `host=名前` で始まる。集計は `substring(note from '^host=([^\n]+)')`。マイグレーション SQL は無い（列を足していない）。公開前にこの SQL を流す作業は無い。
