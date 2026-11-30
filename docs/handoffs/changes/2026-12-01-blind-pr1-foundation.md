## 2026-12-01 blind-pr1-foundation

## Summary

Schema and SQL for `blind_until` / `blind_salt` on `x402_l1_purchases` and `automated_access_prohibited` on `x402_endpoints`. Shared helpers in `src/lib/observatory/blind.ts`. Public readers omit a row while `blind_until` is in the future (`publicPurchaseVisible`). They do not keep the row with a null payer or `tx_hash`. From UTC day `2026-12-15`, the daily anchor replaces payer and `tx_hash` with `blindCommitment` when tx and salt are present, and with `blind:incomplete:<sha256 of the purchase id>` when either is missing. Days on or before `2026-12-14` stay byte-identical. Active blind payers stay off public settlement reads and public `refund_txs` until `blind_until` has passed. KPI own-payer detection loads those addresses from the database.

## SQL (owner applies)

`scripts/sql/2026-12-01-blind-purchases.sql`

## Tests

- `tests/blind-guard-1201.test.ts` (no DB)
- `tests/blind-anchors-1201.test.ts` (no DB)
- `tests/blind-public-surfaces-1201.pg.test.ts` (needs `TEST_DATABASE_URL`)

## Not in this PR

Purchase path (l1-runner), Integrity copy, rules version, parameter publish, PR2 automated-access gating at buy time.