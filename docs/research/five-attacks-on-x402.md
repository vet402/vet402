# Reproduction note: "Five Attacks on x402 Agentic Payment Protocol"

This note reads the paper by Zelin Li, Qin Wang and Zhipeng Wang (arXiv:2605.11781, v1, 12 May 2026, https://arxiv.org/abs/2605.11781) next to the public vet402 ledger. For each attack it says what the paper reports, what the vet402 public data can and cannot show about it, and how to rerun the numbers below.

vet402 is a buyer. It buys from x402 sellers with its own wallets and publishes every attempt. It does not run the paper's testbed and does not attack anyone. So this note reproduces outcomes that a buyer can see on live services, not the attacks themselves.

Every figure below is a count from public files, read on 2026-11-29 (UTC). The commands in "Rerun" print the same counts from the same files. Later reads of live files can differ as the ledger grows. The October freeze does not change.

## Sources

| File | What it is | Read |
| --- | --- | --- |
| https://vet402.com/api/v1/reports/2026-10.json | Summary of the October 2026 freeze. `contentSha256` begins `f1283f365c06`, `rowCount` 9277 | 2026-11-29 |
| https://vet402.com/api/v1/reports/2026-10.csv | The frozen October rows, no header. Columns are in `columns` of the summary | 2026-11-29 |
| https://vet402.com/api/v1/observatory/delivery.csv?days=366 | Delivery value of each settled row. `x-vet402-truncated: false`, 16,465 rows | 2026-11-29T18:10:44Z |
| https://vet402.com/api/v1/sellers/export.csv | One row per active Base listing, 195,569 rows | 2026-11-29T18:10:52Z |

Status and delivery words follow https://vet402.com/observatory/methodology.

## The paper in one table

Table 1 of the paper lists the attacks, their mechanism and the paper's own results. The rows below copy its names and results.

| Attack | Mechanism (paper) | Paper's result (Table 1) |
| --- | --- | --- |
| I-A Revert-grant | Grant before finality | RGP0 5.18%, Byzantine 100% |
| I-B Settlement preemption | Caller-unbound Permit2 `settle()` | Base Sepolia: preemption yields HTTP 402 |
| II Replay / idempotency | No idempotency or binding | DGR = n, live: 248 grants per payment |
| III Header / proxy confusion | Header ambiguity, caching | nginx leak 100%, live CDN leak |
| IV Server selection | Metadata gaming and Sybils | One crafted server 71.8%, five Sybils 60.2% |

Among the paper's mitigations, in its words: "canonical encoding, two-phase settlement, mandatory idempotency with resource binding, and caching hygiene".

## Attack by attack

### I-A Revert-grant (seller loses)

The paper: a seller that grants the resource before the payment is final can serve content whose payment later disappears.

What the vet402 ledger shows: the buyer-side trace of "content served, payment not on chain" is the status `delivered_no_receipt`, where the seller returned `200` and the response carried no settlement receipt. In the October 2026 freeze, 29 of 9,277 rows have this status (26 on Base `eip155:8453`, one each on `eip155:4217`, `eip155:42161` and `eip155:43114`). One more row is `settle_failed` with a `2xx` paid status.

What it does not show: why the payment is missing. A reorg, a facilitator that never submitted, and a seller that does not settle at all leave the same row. vet402 re-reads settlement on chain before it counts a row as `settled`, so a payment that reverted before the re-read does not count as settled in the ledger. The paper's revert rate itself needs its testbed and is not reproduced here.

### I-B Settlement preemption (buyer loses)

The paper: someone who sees the payment header settles it first, and the honest settlement then fails. The buyer pays and gets no service.

What the vet402 ledger shows: the outcome "paid, not served" is what the delivery values measure. Of the 6,995 October rows with status `settled`, 6,491 are `delivered`, 55 are `no_body_observed` (a `5xx` or an empty `2xx` after payment) and 449 are `not_established` (for example a `4xx` or a `202` after payment). This is what an I-B outcome looks like to a buyer.

What it does not show: the cause. A preempted settlement and a seller that takes payment and fails look the same from the buyer side. The ledger does not claim any of these rows were preempted. It records that money moved on chain and what came back.

### II Replay and idempotency (seller loses)

The paper: one payment header replayed many times can unlock many grants when the server does not claim the payment before it grants.

What the vet402 ledger shows: nothing directly. vet402 sends each payment once and does not replay. This attack is measured from the seller side.

Where vet402 applies the paper's mitigation itself: vet402's own paid answers (`GET /api/v1/paid/check`, and pay-per-call above the keyless daily limit) count each MPP transaction as one sale, claimed after the answer is ready and before it is returned. The signature of a landed transaction is public, so vet402 cannot tell from it who paid. The same transaction therefore returns its answer again, within limits: one question and 10 answers for each caller IP, 20 questions and 200 answers in all, until 24 hours after the challenge expires. A test sends one signature in several requests at once and checks that the ledger has one row. These paid routes are off until configured.

### III Header and proxy confusion (seller and buyer lose)

The paper: a shared cache can store a paid response that lacks `no-store` or `private` and serve it to clients that did not pay.

What the vet402 ledger shows: nothing yet. The ledger stores the paid response's status, size and SHA-256 (`response_sha256`, `response_bytes`), not its `Cache-Control` header. A count of paid responses that are publicly cacheable would need vet402 to record that header on each purchase. That is a possible addition, not a current measurement.

### IV Server selection (buyer loses)

The paper: a seller can win an agent's shortlist with crafted metadata or with many look-alike listings, and the agent then pays the attacker's endpoint.

What the vet402 data shows: how concentrated the listings an agent chooses from are. In `sellers/export.csv` there are 195,569 active Base listings across 4,762 hosts. The largest host has 43.3% of the listings. The five largest have 69.4%. A small number of hosts can fill most of a shortlist drawn from such a catalog, the kind of crowding the paper's Sybil experiment creates on purpose.

The same file shows how little of the catalog has a purchase record: vet402 has a purchase attempt on record for 8,897 of these listings, on 3,708 hosts, and on 2,978 hosts at least one listing has the `outcome` `delivered`. A ranking that uses delivery history instead of listing text gives a crafted listing nothing to win until it has been bought from. The paper proposes reputation weighting (its M6) and does not evaluate it. vet402's decision API is one such signal. This note does not measure how well it resists the paper's attack.

## What this note does not claim

- It does not reproduce the paper's testbed rates (RGP0, DGR or the selection rates). Those need the paper's own setup.
- It does not attribute any ledger row to an attack.
- It names no seller. The public files carry resource keys as raw data.

## Rerun

```bash
curl -sL -o oct.json https://vet402.com/api/v1/reports/2026-10.json
curl -sL -o oct.csv  https://vet402.com/api/v1/reports/2026-10.csv
curl -sL -D del.h -o del.csv "https://vet402.com/api/v1/observatory/delivery.csv?days=366"
curl -sL -o sellers.csv https://vet402.com/api/v1/sellers/export.csv
python3 - <<'PY'
import csv, collections, hashlib, json
m = json.load(open("oct.json"))
body = open("oct.csv", "rb").read()
print("sha256 match", hashlib.sha256(body).hexdigest() == m["contentSha256"])
R = list(csv.DictReader(open("oct.csv"), fieldnames=m["columns"]))
print("rows", len(R))
print("delivered_no_receipt", sum(r["status"] == "delivered_no_receipt" for r in R))
D = {r["purchase_id"]: r for r in csv.DictReader(open("del.csv"))}
print("delivery rows", len(D))
S = [r for r in R if r["status"] == "settled"]
print("settled", len(S), collections.Counter(D.get(r["purchase_id"], {}).get("delivery", "missing") for r in S))
L = list(csv.DictReader(open("sellers.csv")))
assert L, "sellers export busy, rerun"
c = collections.Counter(r["host"] for r in L)
top = c.most_common(5)
print("listings", len(L), "hosts", len(c))
print("top1 %.1f top5 %.1f" % (100 * top[0][1] / len(L), 100 * sum(v for _, v in top) / len(L)))
print("delivered_no_receipt by network", collections.Counter(r["network"] for r in R if r["status"] == "delivered_no_receipt"))
print("settle_failed with 2xx", sum(r["status"] == "settle_failed" and r["http_status_paid"].startswith("2") for r in R))
T = [r for r in L if r["outcome"] not in ("not_tried", "not_bought")]
print("tried listings", len(T), "hosts", len({r["host"] for r in T}), "delivered hosts", len({r["host"] for r in L if r["outcome"] == "delivered"}))
PY
```

A `missing` count above 0 for the settled rows means the 366-day delivery file no longer covers October. Freezes made after this note carry the delivery value in the freeze itself.
