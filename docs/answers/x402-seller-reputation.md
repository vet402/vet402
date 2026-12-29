# Is there a reputation or trust score for x402 sellers before I pay?

There is a delivery record you can read for a seller's URL, and it is more useful than a single score: how often content came back after payment, how recently, and to which address the money went. vet402 publishes that record from its own purchases, and it deprecated its 0 to 100 trust score in September 2026 and does not report it as a measurement.

## Read the record for one URL

No key is needed ([free limits](../../README.md#try-in-30-seconds)).

```bash
curl -sG 'https://vet402.com/api/v1/check' --data-urlencode 'url=https://api.exa.ai/search' | python3 -c '
import json, sys
r = json.load(sys.stdin)
print("verdict   ", r["recommendation"] or "NO RECORD", r["reason_codes"])
print("deliveries", r["delivery"])
print("last one  ", (r["evidence_age"] or {}).get("last_delivered_at"))
print("paid to   ", (r["verified_terms"] or {}).get("pay_to"))
print("evidence  ", r.get("record_url"))'
```

`evidence` is a public page listing the purchases, with transaction hashes you can open in a block explorer. If the command fails, read that as NOT CHECKED and do not pay on it.

## Why there is no score

A score of 82 hides what you need to decide. Three deliveries this week and three deliveries last spring can produce the same number, and neither tells you whether the recipient changed yesterday. vet402 now returns one of three words with its reasons and leaves the counts visible.

| Verdict | Read it as |
| --- | --- |
| `ALLOW` | Recent delivery on record. Match the 402 you hold against `verified_terms`, then pay |
| `WARN` | A person should look. `l1_stale` means the last delivery is over 30 days old, and `l1_not_attempted` means vet402 shows no purchase there now |
| `BLOCK` | Do not pay |
| NO RECORD | vet402 has nothing to say about the URL. New sellers start here, so it is no mark against them |
| NOT CHECKED | The lookup itself failed. Try again before you decide |

## How much is each kind of reputation worth?

| Signal | What it shows | How it can mislead |
| --- | --- | --- |
| Listed in a catalog | The seller, or a payment through a facilitator, put it there | A listing says nothing about delivery |
| Payment counts on chain | Wallets sent money to this address | The seller can own those wallets, and the chain does not show what came back |
| Reviews and ERC-8004 feedback | Somebody wrote an opinion | Writing one is cheap. Check that the payment it cites exists |
| A test purchase by a third party | Money went out and content did or did not return | It covers one request at one time, and the tester picks the sellers |
| Your own past purchases | What you received | None for a seller you have not used |

The last row is the strongest, so keep a log. [Verify delivery after payment](./monitor-x402-delivery.md) has a small one.

## What vet402 has not checked

- Opinions. A verdict comes from purchases and probes, and no star rating feeds into it.
- Sellers outside the catalogs it reads, and listed ones it shows no purchase from yet.
- Quality. A search API that returns poor results still counts as delivered.
- Whether the same people run several URLs. One recipient address can stand behind many of them.

I run vet402 and it is one source. Before a large payment, look for a second one that does not depend on it.

## Measured

Read on 2026-12-28 at 20:13 UTC, for payments in the 60 days before:

| Previous vet402 payment to that URL | Payments sent | Content came back |
| --- | --- | --- |
| Brought content back | 1,695 | 1,604 (94.6%) |
| Brought none | 520 | 104 (20.0%) |
| No earlier payment | 5,576 | 4,421 (79.3%) |

The same URL counts separately for each method and chain.

Some of the failures come from the way vet402 formed its request, and the table does not say which side was at fault. The method and later figures are on the [track record](https://vet402.com/track-record). The deprecated score is explained on [x402 trust score](https://vet402.com/x402/trust-score).

Related: [check one API before paying](./check-x402-api-before-paying.md)
