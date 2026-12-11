# L1 purchase wallet

This note is the operating rule for the wallet that pays for L1 checks. It does not change the daily cap, and it does not move funds.

## What the code does

- The purchase key is the environment variable `OBSERVATORY_WALLET_PRIVATE_KEY`, read in `src/lib/observatory/l1-runner.ts`. The value is not recorded here.
- New purchases run only when `OBSERVATORY_L1_ENABLED` is the exact string `true` (`src/lib/observatory/budget.ts`).
- A second stop is the database flag `l1_spending_halt` (`src/lib/observatory/kill-switch.ts`). Turning that flag on stops new purchases without a new deploy. It does not pull coins back.
- The shared daily cap is `DAILY_BUDGET_USD` (25) in `src/lib/observatory/budget.ts`. The cap limits what the runner will sign. It does not limit a transfer signed outside the runner. This note does not change the cap.
- Other keys are different variables: `ANCHOR_BASE_SIGNER` (Base anchor), `REGISTRY_OPERATOR_PRIVATE_KEY` (registry), `VET402_RESPONSE_SIGNING_KEY` (response and receipt signatures). Whether the production values are actually different keys was not checked. The environment was not read.

## Balance

Keep the on-chain balance near a few days of the $25 cap. A leaked purchase key can move the whole balance. The daily cap does not stop that.

Do not put anchor funds, registry funds, or a long-term treasury on this wallet.

## If the purchase key leaks

1. Set `l1_spending_halt` and set `OBSERVATORY_L1_ENABLED` to a value other than `true`, so the runner stops signing.
2. Do not paste the key into chat, tickets, logs, or the repository.
3. The operator moves any remaining balance to a new wallet the operator controls, then funds the new purchase wallet with a small balance. This note does not send that transaction.
4. Replace `OBSERVATORY_WALLET_PRIVATE_KEY` with the new key. Do not copy that key into `ANCHOR_BASE_SIGNER`, `REGISTRY_OPERATOR_PRIVATE_KEY`, or `VET402_RESPONSE_SIGNING_KEY`.
5. Treat the old key as public. Do not turn it back on.

Per-chain switches (`OBSERVATORY_SOLANA_L1_ENABLED` and the other `OBSERVATORY_*_L1_ENABLED` flags) are extra stops for those lanes. The Base path follows `OBSERVATORY_L1_ENABLED` and `l1_spending_halt`.
