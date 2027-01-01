## 2027-01-01 examples/local-spend-rules（x402 署名前の手元ルール）

- **見本**: `examples/local-spend-rules` — `@vet402/sdk@0.16.0` の `createFileSpendLedger`・`evaluateSpendRules`（台帳経由）と `@x402/fetch` の `onBeforePaymentCreation` / `onPaymentCreationFailure` をつなぐ。vet402.com への HTTP は無し。
- **台帳**: 署名前に `reservePayment`、失敗時は `released`、署名後は `unknown`（結果不明も上限に数える）。
- **公開 export に無い物**: `loadSpendRulesFile` と USDC 判定（`isKnownUsdc6` 相当）は見本内の小さな関数で補う（0.16.0 index に無い）。`allowHosts` / `host_not_allowed` は 0.16.0 の `evaluateSpendRules` に無い（見本の試験は `perHost` でホスト別上限）。