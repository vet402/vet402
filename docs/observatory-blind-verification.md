# Blind purchase verification

Integrity Terms 1.3 describe blind purchases: a share of L1 purchases are made from wallets that are not listed on /wallets while in use. The effective UTC instant is not set yet (see `INTEGRITY_1_3_RELEASE` in `src/lib/decision/rules-version.ts`). While `blind_until` is in the future, public readers omit the purchase row and the daily anchor carries a single `blind_commitment` field instead of the raw payer and transaction.

After `blind_until` passes, vet402 publishes the salt for each blind purchase on the UTC day it was attempted.

## Read salts

```
GET /api/v1/observatory/blind/salts?day=YYYY-MM-DD
```

The response lists purchases that

- were attempted on that UTC day,
- have `blind_salt` set,
- have `blind_until` at or before the server time of the request,
- have payer and transaction hash set.

The route does not return `blind_salt` while `blind_until` is still in the future.

## Recompute a commitment

For each item, compute

```
sha256(JCS(["vet402-commit.v1", payer, tx_hash, blind_salt]))
```

The helper in `src/lib/observatory/blind.ts` is named `blindCommitment`. Each item in the JSON response also carries this value as `blind_commitment`.

## Recompute the daily `blind_commitment`

For UTC days on or after the scheduled Integrity 1.3 effective day (once set), when the day was sealed while blind rows were still hidden:

1. Load the anchor day payload with `GET /api/v1/observatory/anchors/day?day=YYYY-MM-DD&view=current` and read `blind_commitment` if present.
2. Load salts with `GET /api/v1/observatory/blind/salts?day=YYYY-MM-DD` after every listed purchase has passed `blind_until`.
3. For each salt item, build the projected row the anchor code uses (`projectBlindAnchorRow` in `src/lib/observatory/anchors.ts`): same columns as the anchor select, with payer and `tx_hash` replaced by `blind_commitment`, and `blind_until` / `blind_salt` dropped from the public projection.
4. Sort projected rows by purchase id ascending and compute `aggregateBlindAnchorCommitment` (sha256 of the JCS array of those rows). It must equal the `blind_commitment` field on the day payload.

Blind purchase rows join past-day rollups only after the wallet retires, at the same time public readers start counting them in `x402_daily_metrics`.