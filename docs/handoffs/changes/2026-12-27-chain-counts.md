## 2026-12-27 chain-counts

## What

- `GET /api/v1/delivery/sellers.json` now emits **one row per URL, method and chain vet402 paid on** in the 30-day window. Row `network` is that paid chain. Counts, rates, `last_delivered_*`, and pay-policy hints on a row use only purchases on that chain.
- Bazaar `by-resource` / `annotate`, pay-policy YAML, and after-pay row pick read the same rows. With no network hint, pick order is listing chain row, then newest `last_attempt_at_30d`.
- Observatory record page L1 summary states **All chains**, full history, and points to the verdict card (30-day window) and sellers.json (per-chain rows).

## What did not change

- Field names on sellers.json (`last_delivered_network_30d`, `last_delivered_at_30d`, `last_delivered_pay_to_30d`, `last_delivered_tx_30d`, `url`, `method`, `record_url`) and their meaning for the named purchase.
- checkSeller / recommendation / reason_codes (still all chains in the window).

## Verify

- `npx tsc --noEmit`
- `npx eslint` on touched paths
- `env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/delivery-sellers-chain-counts.test.ts tests/delivery-sellers-feed-contract.test.ts tests/bazaar-delivery.test.ts tests/pay-policy.test.ts tests/after-pay.test.ts`
- `TEST_DATABASE_URL=… npx tsx --test --test-concurrency=1 --test-force-exit tests/delivery-sellers-chain-counts.pg.test.ts tests/delivery-sellers.pg.test.ts` (and other delivery/sellers pg tests as in CI)