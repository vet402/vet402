# @vet402/middleware

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

Drop-in x402 transaction gate for Express, Next.js, and Hono. Fail-closed by default: a decision fetch failure blocks the payment, and only a clean `ALLOW` verdict passes. The default policy blocks `WARN` too.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

> **BREAKING (v0.2.0): fail-closed by default — money moves only on ALLOW
> unless you explicitly opt out.** The default `policy: "allow-only"` blocks
> any verdict that is not `ALLOW` (a blocked WARN carries reason
> `recommendation_not_allow`). The pre-0.2.0 behaviour (WARN allowed
> downstream) is now the explicit opt-out `policy: "block-only"`; custom
> `blockOn`/`warnOn` banding requires `policy: "custom"`.

The `allow-only` policy above applies to the Express, Next.js, and Hono route
gates in this package. The `withVet402` facilitator wrapper is separate: its
default `mode: "observe"` does not stop payments, and `mode: "enforce"` refuses
only `BLOCK` unless you change `blockOn`.

This is the productized form of the `facilitator-gate` and `x402-trust-gate`
reference adapters. The x402 payment gate stays your beacon; this middleware
reads Vouch before it settles.

```bash
npm install @vet402/middleware
```

The gate reads a wallet or payee score from vet402, which needs an API key. Get a free key at [vet402.com/signup](https://vet402.com/signup) (Free includes 3,000 lookups a month) and export it as `VET402_API_KEY` (`VOUCH_API_KEY` is the older name and still works). Without a key, creating the gate throws `missing_api_key` before any request is made.

> **Which default do you have?** Check with `npm ls @vet402/middleware`.
> **0.1.0** ships the old lenient default (a `WARN` passes downstream) and has
> no `policy` option — set `blockOn: ["BLOCK", "WARN"]` to get the fail-closed
> posture today. **0.2.0 and later** are fail-closed out of the box, and the
> `policy` option documented below exists there.

## Express — three lines

```typescript
import { createExpressGate } from "@vet402/middleware/express";

// Mount AFTER x402 verification so `req.payer` is set.
app.use("/api/paid", createExpressGate({
  apiUrl: process.env.VOUCH_API_URL!,   // https://vet402.com/api/v1
  apiKey: process.env.VOUCH_API_KEY!,
  getAddress: (req) => req.payer,       // the counterparty to vet
}));
```

Anything but `ALLOW` returns `403 { error: "trust_blocked", ... }` before
your handler runs (default `policy: "allow-only"`). `ALLOW` continues with
the full decision on `req.vouchTrust`; under the `"block-only"` /`"custom"`
opt-outs a `WARN` also continues and fires `onWarn`.

## Next.js (App Router)

```typescript
import { withVouchGate } from "@vet402/middleware/next";

export const POST = withVouchGate(
  {
    apiUrl: process.env.VOUCH_API_URL!,
    apiKey: process.env.VOUCH_API_KEY!,
    getAddress: (req) => verifiedPayer(req), // the payer from the verified payment
  },
  async (req, trust) => Response.json({ ok: true, trust }),
);
```

`verifiedPayer` is your own function. It returns the payer address your x402
verification confirmed for this request.

Or inline with `createNextGate(...).check(address)` → `{ decision, response }`,
returning `response` when it is non-null.

## Hono

```typescript
import { createHonoGate } from "@vet402/middleware/hono";

app.use("/api/paid/*", createHonoGate({
  apiUrl: process.env.VOUCH_API_URL!,
  apiKey: process.env.VOUCH_API_KEY!,
  getAddress: (c) => c.get("payer"),
}));
```

## Facilitator — one wrapper

For an x402 facilitator. Wrap the object that has `verify` and `settle`; every
payment's seller URL (x402 v1 `paymentRequirements.resource`, v2
`paymentPayload.resource.url`) and `payTo` are looked up on vet402 with
`GET /check`.

```js
import { withVet402 } from "@vet402/middleware/facilitator";

const facilitator = withVet402(myFacilitator, {
  apiUrl: "https://vet402.com/api/v1",
  apiKey: process.env.VET402_API_KEY,
  onResult: (r) => log.info({ vet402: r }),
});
```

Defaults never stop a payment: `mode: "observe"` returns your own verify and
settle answers unchanged and sends the vet402 result to `onResult` only. A
vet402 timeout (150 ms), network error or non-200 is `outcome: "unreadable"`
and never refuses (`failMode: "closed"` is an explicit opt-in). Under
`observe` your verify and settle never wait for vet402; under `enforce` the
lookup runs alongside your own verify and is cut at `timeoutMs`.
When vet402 has no verdict for the chain of the payment, a `BLOCK` of the same
URL on another chain is the result, unless its only BLOCK reason is `l0_fail`. Any other verdict of another chain is not used.

`mode: "enforce"` refuses only `BLOCK` by default (`blockOn` to change). A
refused verify becomes `{ isValid: false, invalidReason: "vet402_blocked" }`;
a refused settle returns `{ success: false, errorReason: "vet402_blocked", transaction: "", network }`
without calling your facilitator. `blockOnPayToMismatch: true` also refuses a
`payTo` that is not among the recipients vet402 paid and confirmed delivery to
on that network. Each result carries `recommendation`, `notInCatalog`,
`payToVerified` and `wouldBlock`, in both modes.

`network` can be a CAIP-2 id or one of these names: `base`, `base-sepolia`, `celo`, `polygon`, `polygon-amoy`,
`kaia`, `arc`, `arc-testnet`, `ethereum`, `arbitrum`, `optimism`, `avalanche`, `avalanche-fuji`, `bnb`, `bsc`,
`tempo`, `solana`, `solana-mainnet`, `solana-devnet`, `stellar`, `hedera`, `keeta`, `xrpl`. With any other name
`payTo` cannot be checked. The result then has `payToVerified: null` and `payToReason: "network_unknown"`, and
`blockOnPayToMismatch` does not refuse it.

vet402 does not hold funds, sign or submit anything here.

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `scoreSource` | `"wallet"` | `"wallet"` (the x402 beacon) or `"payee"` (buyer-side receiving history). |
| `decisionSource` | `"score"` | Product spec §9.3 seller mode. `"decision"` consults `GET /resources/{resourceId}/decision?role=payee&payer=…` — facts and recommendation arrive in one document; a response without `facts` is blocked. The role is fixed to `payee` (post-settlement payer check). The buyer-side "stop before signing" wiring is not part of this package yet. |
| `resourceId` | — | Required with `decisionSource: "decision"`: the §5 `resource_id` (sha256 hex) of the resource being served. Get it from `GET /resolve?q=<url>`. |
| `idempotencyKey` | — | `(address) => string`. Sent as `Idempotency-Key`; the API does not charge a second rate-limit unit for the same (resource, payer, key) within 10 minutes. |
| `policy` | `"allow-only"` | `"allow-only"` blocks anything that is not ALLOW (fail-closed). `"block-only"` lets WARN through (pre-0.2.0 behaviour). `"evidence"` lets a WARN through only when it clears `requireEvidence` (keeps every data-quality refusal). `"custom"` bands with your own `blockOn`/`warnOn` **and switches the staleness/degraded gates off**. |
| `requireEvidence` | — | Evidence floors for `policy: "evidence"`: `minL1Deliveries`, `minL1DistinctBuyers`, `minX402Payments`, `minDistinctPayers`. Required by that policy, rejected under any other, and needs `scoreSource: "payee"`. |
| `blockOn` | `["BLOCK"]` | Recommendations that block. Requires `policy: "custom"` (rejected otherwise, never silently ignored). |
| `warnOn` | `["WARN"]` | Recommendations that warn (still allowed). Requires `policy: "custom"`. |
| `minScore` | — | Stricter numeric floor (0–100): block below it even on ALLOW. |
| `failMode` | `"closed"` | `"closed"` blocks on a lookup failure; `"open"` allows it (flagged `degraded`). |
| `timeoutMs` | `5000` | Score-lookup timeout — a hung Vouch never hangs the payment path. |
| `blockStatus` | `403` | HTTP status returned on a block. |

Every decision carries `{ action, recommendation, score, reason, degraded }`.
`degraded: true` marks a verdict that came from `failMode`, not a real
score — log or alert on those so trust-blind settlements are visible.

## Settlement attestation (optional)

Feed successful settlements back so future scores weight them (10% of the
score). Provide `getAttestation` on any adapter; it is fire-and-forget — a
failed attestation never fails the paid request.

```typescript
createExpressGate({
  /* ...as above... */
  getAttestation: (req) => req.paymentTxHash
    ? { wallet: req.payer, txHash: req.paymentTxHash, resource: req.path }
    : undefined,
});
```

## Non-custodial

The gate reads a score and returns a verdict. It never touches keys, funds,
signing, or transaction submission — settlement stays with your x402 stack.

## Links

- [API key](https://vet402.com/dashboard/keys) — `VOUCH_API_KEY`
- [API docs](https://vet402.com/docs/api) · [OpenAPI spec](https://github.com/vet402/vet402/blob/main/docs/openapi.yaml)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [x402 integration guide](https://github.com/vet402/vet402/blob/main/docs/x402-integration.md)
- [`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk) — buyer side (SpendGuard)
- [`@vet402/mcp-server`](https://www.npmjs.com/package/@vet402/mcp-server) — MCP tool

MIT · [vet402](https://vet402.com)


## What the default actually does today (measured 2026-08-25)

**Under `policy: "allow-only"` this gate currently blocks every counterparty
that exists.** That is not a bug in the gate — it is what the engine's own
banding says, and you should know it before you wire the default into a
payment path:

- an unregistered bare wallet is capped at **62** by the wallet engine
  (identity 30, reputation 30, wallet 100, x402 50 → weighted 62);
- a payee with no *independent* receiving record is capped at **69**
  (`PAYEE_THIN_SCORE_CEILING`, the 2026-08-13 score-manipulation ruling);
- the ALLOW line is **70**.

So on the operator benchmark published at <https://vet402.com/accuracy>, the
17 known-good addresses (Vitalik, the Ethereum Foundation, Coinbase, Kraken,
the ENS DAO treasury, Gitcoin) come back **0 ALLOW / 17 WARN / 0 BLOCK**, and
a live payee with 48 delivery-verified L1 receipts and zero failures still
scores WARN.

**The default is deliberate and is not changing**: "we could not verify this"
has to keep meaning "do not pay". But do not reach for `"custom"` to get
moving — `"custom"` also turns off the staleness (H-2) and degraded/partial
gates, which is almost never what you meant. Use `"evidence"`:

```ts
const gate = createTrustGate({
  apiUrl, apiKey,
  scoreSource: "payee",
  policy: "evidence",
  requireEvidence: { minL1Deliveries: 3, minL1DistinctBuyers: 2 },
});
```

A WARN now passes **only** when the payee's measured receiving record clears
those floors. BLOCK still blocks, a degraded/stale/partial read still blocks,
and a missing evidence field counts as zero — absence is never a pass.

## Seller edge

vet402 adds one call beside the seller's own payment check. vet402 does not settle the payment and does not receive the funds. The seller keeps the facilitator the seller already uses.

Express:

```ts
app.use("/paid", createExpressSellerEdge(sellerEdgeConfig))
```

Hono:

```ts
app.use("/paid/*", createHonoSellerEdge(sellerEdgeConfig))
```

Next.js:

```ts
export const POST = withSellerEdge(sellerEdgeConfig, handler)
```

Cloudflare Workers:

```ts
export default { fetch: withWorkerSellerEdge(sellerEdgeConfig, handler) }
```

Lambda@Edge:

```ts
export const handler = withLambdaEdgeSellerEdge(sellerEdgeConfig, handler)
```

A fake payment, a replayed payment, or a payment whose amount or destination does not match the offer stops before the handler. The body is not returned. A matching payment adds a signature over the body hash on the response and writes the seller leg to the E6 record.

A 4xx hold is not scored as a seller miss.

`edge.latency().statement` is the sentence vet402 publishes for the overhead. That sentence includes the measured p95. vet402 does not fill it in before measuring.

`createSellerChainReader` reads `eth_chainId` and `eth_getTransactionReceipt` on the RPC the seller passes in. vet402 does not send a transaction. Pass `payTo` and `amount` so the reader can match the transfer.

An external `replay` store passed into `createSellerEdge` must implement `addIfAbsent` for atomic reservation. Without it, `createSellerEdge` throws at startup (pass `allowUnsafeReplayStore: true` only in tests).

vet402 publishes that overhead sentence on `GET /api/v1/observatory/state` as `sellerEdgeOverhead.statement`.
