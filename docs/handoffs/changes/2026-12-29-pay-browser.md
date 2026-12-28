## 2026-12-29 pay-browser

- **何を**: 契約の財布（Safe など）への 402 を `contract_wallet_not_supported` にそろえ、鍵なしの有料口にブラウザ向け CORS（`Access-Control-Allow-Origin: *`、支払いヘッダの expose、OPTIONS 204）を付けた。
- **なぜ**: ほかのサイトのページから 402 が読めず OPTIONS が 405 だったことと、署名不一致の語だけでは契約の財布を直せないことへの対応（設計 pay-browser）。
- **影響**: `src/lib/api/paid-cors.ts`（新規）、`src/lib/paid-check/base-core.ts`・`handler.ts`、`src/lib/observatory/priority-retest-intake.ts`、付けた口の `route.ts`、`GET /api/v1/check` の OPTIONS、`docs/openapi.yaml`・`docs/x402-integration.md`、試験と変異台本。払える人・額・受取先・記録は変えていない。