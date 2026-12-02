## 2026-12-02 Solana 報告 第1号 — 4xx（inconclusive）の但し書き

- **何を**: 凍結 CSV の `delivery` / `delivery_reason` から `monthNotEstablished` を再現スクリプトが算出し、`content/reports/solana-2026-11.json` と公開頁の表・段落に載せた。491 / 427 / 87.0% の定義はそのまま。代わりに not_established 64（settled_4xx 57、no_http_status 7）と、inconclusive 4xx を分母から除いた 427 / 434（98.4%）を表で示す。方法論 `/observatory/methodology` へのリンク付き短文を追加。
- **なぜ**: 支払い後 4xx は vet402 側の要求の形が原因でありうるため、売り手の不達と数えない方針を月次報告でも明示する必要があった。
- **正しさの根拠**: 公開 `GET /api/v1/reports/2026-11.csv` の Solana settled 491 行を再集計。delivered 427、not_established 64（settled_4xx 57、no_http_status 7）。57 行の request_body は none 26・empty 14・declared 13・pay_skills_example 4、request_query は 57 行すべて `empty`、resource_key に `test` を含む行 26。`python3 scripts/reports/reproduce-solana-month.py 2026-11` の `month_not_established` 行が JSON と一致する試験。
- **影響**: `/x402/report/solana/2026-11` のみ。ハッシュ・再現スクリプトの既存出力（monthFigures）は不変。
- **試験**: `npx tsc --noEmit` exit 0、`env -u DATABASE_URL -u POSTGRES_URL npm test` fail 0。
- **commit**: `ff2f1bb8`（データ＋再現スクリプト）、`7fbb43e6`（公開頁）、`a8c29cad`（試験）、`dd6700da`（本申し送り）。push なし。