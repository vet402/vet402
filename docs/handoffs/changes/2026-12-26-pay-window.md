## 2026-12-26 試し買いの署名期限を売り手の maxTimeoutSeconds に合わせる（上限 300 秒）

- `x402-payer.ts`: `MAX_AUTHORIZATION_WINDOW_SECONDS` を 300、`DEFAULT_AUTHORIZATION_WINDOW_SECONDS` を 120 に分離。`authorizationWindowSeconds` を追加。
- `xrpl402-payer.ts`: 未指定の窓は DEFAULT 120。ledger 幅は 300 秒まで。
- `stellar402-payer.ts` / `recover-late.ts` / `payer-balance-history.ts`: コメントと上限の前提を 300 秒に更新。
- 試験: `tests/pay-window.test.ts`（設計表の行）、`tests/l1-budget-burn.test.ts` の P2 を更新。変異は `scripts/test-mutations-pay-window.mjs`。
- 範囲外: USDC Pro の verify 回数上限（別発注）、`src/lib/billing/`、`l1-runner.ts` の行（注のみ）。