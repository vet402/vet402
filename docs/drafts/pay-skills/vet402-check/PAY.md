---
name: check
title: "vet402"
description: "Seller delivery records for x402 and MPP URLs. vet402 pays listed sellers with its own wallets and re-reads each payment on chain. Returns ALLOW, WARN or BLOCK, reason codes, the payTo, amount and network it paid, and a public record URL."
use_case: "Use when an agent is about to pay an x402 or MPP URL and wants the seller's delivery record first: pre-payment seller checks, payTo address checks, skipping endpoints that took payment without returning content, and spend audit evidence."
category: security
service_url: https://vet402.com
openapi:
  path: openapi.json
---

vet402 buys from listed x402 and MPP sellers with its own wallets, re-reads each payment on chain, and records whether the paid call returned content. `GET /api/v1/paid/check?url=<seller URL>` returns that record for one URL.

The answer carries the same fields as the free `GET https://vet402.com/api/v1/check`, plus published seller verdict history, which allows 60 calls per minute per IP on the free route. The paid route has no per-minute cap after payment. Each call costs $0.002 in USDC, on Solana through MPP or on Base through x402.

## Spend-aware usage

- Pass the exact URL the agent is about to pay. Records are kept per URL, so two routes on one host can have different records.
- Under 60 checks a minute, the free route gives the same answer at no cost.
- Reuse an answer until its `as_of` is older than the decision allows.
- `recommendation: null` with `not_in_catalog: true` means vet402 has no record of the URL. It says nothing about the seller, and the paid route returns it with `charged: false`.
