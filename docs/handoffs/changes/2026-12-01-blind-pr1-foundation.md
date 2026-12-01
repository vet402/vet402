## 2026-12-01 blind-pr1-foundation

## Summary

Schema and SQL for `blind_until` / `blind_salt` on `x402_l1_purchases` and `automated_access_prohibited` on `x402_endpoints`. Shared helpers in `src/lib/observatory/blind.ts`. Public readers omit a row while `blind_until` is in the future (`publicPurchaseVisible`). They do not keep the row with a null payer or `tx_hash`. From UTC day `2026-12-15`, a row whose `blind_until` is after that UTC day's start is left out of `canonicalDayPayload` rows. One `blind_commitment` field on that object is the sha256 of the JCS array of those rows (id order), with payer and `tx_hash` replaced by `blindCommitment` or `blind:incomplete:<sha256 of the purchase id>`. The field is omitted when that day has no such row, and it is not an extra row, so `count` stays `rows.length`. Days on or before `2026-12-14` stay byte-identical to the unprojected select. The split uses the day's start, not `now()`, so the same day recomputes to the same bytes after `blind_until` has passed. Opening the aggregate still needs `blind_salt`, which stays in the database and off public surfaces. Dropping the rows with no aggregate would leave them outside the root, so a later reader could not show they were included. Active blind payers stay off public settlement reads and public `refund_txs` until `blind_until` has passed. KPI own-payer detection loads those addresses from the database.

## SQL (owner applies)

`scripts/sql/2026-12-01-blind-purchases.sql`

## Tests

- `tests/blind-guard-1201.test.ts` (no DB)
- `tests/blind-anchors-1201.test.ts` (no DB)
- `tests/blind-public-surfaces-1201.pg.test.ts` (needs `TEST_DATABASE_URL`)

## Public counts (2026-12-01 rereview)

Seller ops (`fetchSellerOpsFromDb`) counts, sums, and purchase ids use `publicPurchaseVisible`. State, chain, facilitator, settled-window, lifecycle, answer-check, reliability, accuracy, measurement-age, and the daily metrics rollup do too. A count is not left in because the query omits payer and tx.

Recomputing a UTC day before `2026-12-15` does not change L1 attempts or spent units: blind rows are not written before that day, and a row with `blind_until` NULL stays in the rollup. After `blind_until` passes, a later recompute of that later day includes the row, because the rollup predicate follows `now()` the same way as the other public readers.

## Not in this PR

Purchase path (l1-runner), Integrity copy, rules version, parameter publish, PR2 automated-access gating at buy time. PR2 still lists internal readers (settlement verifier, buyer facts, KPI stdout).