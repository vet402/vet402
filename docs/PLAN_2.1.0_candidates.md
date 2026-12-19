# PLAN 2.1.0 candidates (frozen types.ts batch)

Registered Phase 2–3 contract additions per spec v2.2 D-2. Beta gate before freeze as types.ts 2.1.0.

| ID | Item | Schema / notes |
|---|---|---|
| P2-1 | `declaration.v2` | minBytes <= maxBytes → `E_INVALID_DECLARATION`; deterministic rules; zkTLS latency |
| P2-2 | `get_price_reference` | use_bucket vocabulary; k-anonymity; effective price (shipped on vet402.com, not 2.0.0) |
| **P2-3** | **`seller_attestation.v1`** | **Public GET /api/v1/seller-attestation; MCP check_my_x402_endpoint extension; TTL ≤ 7d; revocation list; neutrality v1-frequency-only** |
| P3-1 | `mandate.v1` + `verify_mandate` | ERC-7710/7715 draft adapters; fail-close revocation |
| P3-2 | `AgreedTerms` | EIP-712 dual signatures; quoteRef vs 402 accepts |
| P3-3 | `parentOrderRef` | `parentCommitment` + SubcontractBind |

P2-3 is implemented on vet402.com without changing frozen bridge types.ts 2.0.0.