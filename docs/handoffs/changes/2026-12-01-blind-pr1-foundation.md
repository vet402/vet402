## 2026-12-01 blind-pr1-foundation

## Summary

Schema and SQL for `blind_until` / `blind_salt` on `x402_l1_purchases` and `automated_access_prohibited` on `x402_endpoints`. Shared helpers in `src/lib/observatory/blind.ts`. Public readers mask payer and `tx_hash` while `blind_until` is in the future. Daily anchor payload replaces payer and `tx_hash` with `blindCommitment` from UTC day `2026-12-15` onward; earlier sealed days are unchanged.

## SQL (owner applies)

`scripts/sql/2026-12-01-blind-purchases.sql`

## Tests

- `tests/blind-guard-1201.test.ts` (no DB)
- `tests/blind-anchors-1201.test.ts` (no DB)
- `tests/blind-public-surfaces-1201.pg.test.ts` (needs `TEST_DATABASE_URL`)

## Not in this PR

Purchase path (l1-runner), Integrity copy, rules version, parameter publish, PR2 automated-access gating at buy time.