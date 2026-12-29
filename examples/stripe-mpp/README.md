# MPP (Tempo): vet402 before payment

This example shows a minimal buyer flow for an MPP (Tempo) listing: receive the 402 challenge, call vet402, and only then invoke your payment function. It does not sign or send funds. Replace `pay` with your Tempo client (for example mppx).

## Flow

1. `GET` the listing URL. MPP listings answer **402** with `WWW-Authenticate: Payment …` (Tempo charge challenges).
2. `GET https://vet402.com/api/v1/check?url=<listing url>` (no API key). Without a key, the first 1,000 calls per IP each UTC day are free. vet402 returns `recommendation` (`ALLOW`, `WARN`, or `BLOCK`), `reason_codes`, and for MPP directory URLs the same record fields as x402 listings.
3. **BLOCK** stops before payment.
4. **WARN** and `not_in_catalog` proceed unless you set `blockOnWarn: true` in policy (same default as the Nanocode guard example).
5. **ALLOW** calls your `pay({ resourceUrl })` stub.
6. When the check body includes `receipt`, the example `POST`s once to `/api/v1/receipts/verify` before pay (still no signing).

## Files

| File | Role |
|------|------|
| `src/vet402.ts` | `vet402Check`, `payDecisionFromCheck`, optional `vet402VerifyReceipt` |
| `src/flow.ts` | `buyMppListingAfterCheck` wires 402, check, verify, pay |
| `test/flow.test.ts` | Mocked fetch: BLOCK skips pay, ALLOW pays, receipt verify |

## Run

```bash
cd examples/stripe-mpp
npm install
npm test
```

Tests use injected `fetch` only. They do not call production vet402 or Tempo.

## Plug in payment

```ts
import { buyMppListingAfterCheck } from "./src/flow.ts";

await buyMppListingAfterCheck({
  resourceUrl: "https://seller.example/mpp/resource",
  pay: async ({ resourceUrl }) => {
    // Sign and send the MPP credential here (mppx, Stripe SDK, etc.).
  },
});
```