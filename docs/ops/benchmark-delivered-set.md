# Operator benchmark, second known-good set: sellers with L1 delivery records

Rule version 2, fixed 2026-12-08 (version 1: 2026-11-30). The rule lives in `src/lib/benchmark/delivered-set.ts`.
Changing it bumps `DELIVERED_SET_RULE_VERSION` and this file in the same commit.

## Why a second set

The first known-good set (`src/lib/benchmark/dataset.ts`, 17 addresses) is long-running,
publicly attributed wallets. Their reputation was earned mostly off Base, and most have
almost no Base history (`docs/ops/benchmark-2026-12.md`). The engine asks whether there is
verified payment evidence on Base, so that set mostly measures something the engine does not
look at. The second set asks the engine about sellers vet402 has paid and seen deliver.

The first set stays as it is. Its addresses, labels, scan, and figures do not change, and the
two sets are reported side by side, never added together.

## Selection rule (version 2)

From `x402_l1_purchases` in the last 30 days, grouped by `lower(pay_to)`:

| condition | value |
|---|---|
| delivered rows (`deliveredPredicate`: settled, paid HTTP 2xx except 202, body not empty) | at least 5 |
| delivered / judged settled (settled minus held `settled_4xx` minus settled rows whose result vet402 did not see, a 202 Accepted or no HTTP answer; the `deliveryRatePct` denominator. Version 1 did not subtract those) | at least 90% |
| `pay_to` | an EVM address, not on the operator's own denylist |
| set size | at most 25, by delivered count descending, then `pay_to` ascending |

The set is recomputed on each scan, so a seller enters or leaves it as its last 30 days change.

## How it is scored and stored

- Engine: the payee engine (`scorePayeeWallet`), the "should my agent pay this wallet"
  question. The first set keeps `scoreWallet`.
- Rows keep `source = operator_benchmark` and `signals.kind = benchmark_seed`, so the external
  accuracy report and the payee engine's outcome feed exclude them, as they exclude the first
  set. `evidence.benchmarkSet = l1_delivered` tells the sets apart.
- Each seller is carried as an ID, `l1d-` plus the first 12 hex characters of
  `sha256(lower(pay_to))`. Public surfaces show counts only.
- A verdict that could not read its inputs (`degraded`) is not recorded, the same rule as the
  first set. The scan runs weekly from `/api/cron/benchmark-delivered-scan`.

## Read this before quoting the number

The payee engine uses L1 delivery records as evidence, and this set is chosen by the same
records. A high ALLOW share shows the engine agrees with what vet402 observed. It is not an
independent check of the engine. Independent outcomes are A-X R4 (`self_observed`).
