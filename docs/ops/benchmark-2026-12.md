# Operator benchmark: why the known-good set reads 0 ALLOW (2026-11-30)

Scope: TEN_OUT_OF_TEN A-X R1. Addresses are referred to by ID in dataset order
(`good-01` is the first `good(...)` entry in `src/lib/benchmark/dataset.ts`).
No rule, threshold, label or dataset entry is changed by this note.

## What the ledger says

Read from `https://vet402.com/api/v1/accuracy` at 2026-11-30T00:18:59Z (`generatedAt`):

| class | total | ALLOW | WARN | BLOCK |
|---|---|---|---|---|
| known-bad | 25 | 0 (missed) | 17 | 8 |
| known-good | 17 | 0 | 17 | 0 |

`lastScanAt` is 2026-11-11T09:31:03Z. The weekly scan has recorded nothing since
(see "Why the ledger is frozen" below).

## Cause 1: the arithmetic caps a bare wallet at WARN

`scoreWallet` scores an address with no ERC-8004 registration on four axes, weights
from `SCORE_WEIGHTS` (`src/lib/chain/config.ts`), divided by their sum 0.80:

| axis | weight | bare wallet value |
|---|---|---|
| identity | 0.05 | 30 (fixed) |
| reputation | 0.10 | 30 (fixed) |
| wallet age and tx count | 0.25 | at most 95 |
| economic activity (x402 settlements, L1 purchases) | 0.40 | 30 floor when both are 0 |

Best case with no settlement and no L1 purchase: (1.5 + 3 + 23.75 + 12) / 0.80 = 50.3.
ALLOW starts at 70. So any address in this state is WARN, however old and busy it is.
`tests/benchmark.test.ts` pins this ("a bare wallet with no settlement and no L1
purchase cannot reach ALLOW").

The engine comment used to say an established wallet history was a route above WARN.
It is not. The evidence gate (`hasVerifiableEvidence`) lifts the cap, but the weights
still stop at 50. The comment is corrected in this change.

## Cause 2: most of the known-good set has almost no Base history

The set was built from long-running, publicly attributed addresses whose history is
mostly on Ethereum mainnet. Outgoing Base transactions (nonce), read with
`eth_getTransactionCount` on `https://mainnet.base.org` at 2026-11-30T00:22:05Z:

| ID | Base nonce | ID | Base nonce |
|---|---|---|---|
| good-01 | 70 | good-10 | 0 |
| good-02 | 0 | good-11 | 0 |
| good-03 | 480 | good-12 | 0 |
| good-04 | 25 | good-13 | 0 |
| good-05 | 20 | good-14 | 0 |
| good-06 | 14 | good-15 | 0 |
| good-07 | 16 | good-16 | 0 |
| good-08 | 9 | good-17 | 1 |
| good-09 | 6,703,763 | | |

Nine of 17 have sent at most one transaction on Base. A rule that lets these clear
ALLOW without any settlement or purchase would also clear any quiet wallet, so loosening
the wallet axis is not a fix. The nonce counts sent transactions only, so it is a lower
bound on the tx count the engine reads from Blockscout counters.

## Cause 3: the per-address reason was not visible

The stored signals of each seeded verdict already hold the inputs above. Until this
change nothing read them back. `/api/v1/accuracy` now returns
`operatorBenchmark.knownGood.notAllowedCauses` (one cause per not-ALLOW address, in a
fixed order, summing to warned + blocked) and `scanAgeDays`:

- `unmeasured_input`: a read failed, the verdict is fail-closed, not a finding
- `sybil_flag`: a hard sybil flag about the subject
- `no_payment_history`: 0 verified settlements and 0 L1 purchases (Cause 1)
- `below_allow_threshold`: payment history exists, score still under 70
- `signals_missing`: the row carries no signals

The per-ID split of the 2026-11-11 rows was not read for this note (it needs the
production database). The first scan after deploy publishes the split in the API.

## Why the ledger is frozen since 2026-11-11

Since 2026-11-17 the checkpoint the wallet to agent resolver trusts
(`identity_registry_wallets`) stopped moving. Once it was more than two days behind the
chain tip, every bare-wallet score failed with `agent_resolve_unavailable`, and the weekly
scan recorded 0 rows. This is fixed separately (branch `tenA-wallet-index`).

## What would move known-good to ALLOW without loosening a rule

1. A known-good address that has a verified x402 settlement or an L1 purchase can clear
   ALLOW today. The economic axis is the evidence the product is built on.
2. The set measures reputation earned off Base, while the engine answers "is there
   verified payment evidence on Base". A second known-good set made of sellers with
   recent L1 delivery records would measure the engine on its own question. Adding it is a
   dataset change (`BENCHMARK_DATASET_VERSION` bump, published selection rule, both sets
   reported side by side). It needs an owner decision, since replacing a set to improve
   the number is ruled out by the spec.
3. `self_observed` outcomes (A-X R4) give each class a second, independent check.
