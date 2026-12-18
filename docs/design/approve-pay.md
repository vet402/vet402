# Payment approval (human in the loop)

## Purpose

MCP agents can call `request_payment_approval` so a human reviews vet402's ALLOW verdict and live 402 terms, then signs one EIP-3009 authorization in a browser wallet. The agent polls `get_payment_approval` and attaches the returned header when calling the seller. vet402 never holds payer keys, never submits the seller request, and never moves funds.

## Data flow

1. Agent → MCP `request_payment_approval` (url, optional network, optional max_amount_usd ≤ 5).
2. Server → `check_x402_seller`, then `diagnoseLive` (unpaid 402 read).
3. Server creates `payment_approval_requests` row only if recommendation is ALLOW and live Base USDC terms match `verified_terms` via `matchDeclaredPayTerms`.
4. Human opens `https://vet402.com/approve/<id>`, connects EIP-1193 wallet, signs `TransferWithAuthorization` (Base USDC).
5. Server verifies signature (amount, payTo, asset, validBefore window), stores encoded payment header once.
6. Agent → `get_payment_approval` → attaches header → calls seller.
7. Agent may use `check_payment_proof` / `check_after_payment` per `after_pay` hints.

## Limits

| Control | Value |
|--------|--------|
| Request TTL | 15 minutes |
| Per-request amount cap | 5 USDC (6-decimal atomic), not raised by env |
| Agent `max_amount_usd` | Optional lower cap only |
| Signed header retention | Returned once on `get_payment_approval`, then cleared; unclaimed headers expire after 10 minutes |
| Chain | Base mainnet USDC EIP-3009 only |
| Rate limits | MCP `approve-request` 10/min/IP; sign/reject 30/min/IP |

## Threats and mitigations

| Threat | Mitigation |
|--------|------------|
| Agent supplies malicious payTo/amount | Terms taken only from live 402 after check; agent fields ignored |
| payTo swap after human reviews page | Signature must match stored payTo, amount, asset; server recovers signer |
| Replay of approval | Row moves pending → approved once; second sign gets `already_approved` |
| Stolen approval id | Id is unguessable; header TTL short; no PII in row |
| vet402 hot wallet | No server-side signing; browser wallet only |
| Log leakage | Routes use `logServerErrorSafe`; signatures not logged |
| Oversized authorization window | `validBefore` bounded above and below server time |
| WARN/BLOCK seller | Request refused; no row |
| DB unavailable | MCP 503; page 404 |

## Out of scope

- Facilitating settlement or refund
- Non-Base rails on the approve page
- Raising the 5 USDC cap without product and security review

## Deployment

Apply `scripts/sql/2026-12-18-payment-approval.sql` on production before enabling writes. Schema mirror: `paymentApprovalRequests` in `src/lib/db/schema.ts`.