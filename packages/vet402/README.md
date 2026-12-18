# vet402

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

One npm package for buyer checks and seller-side x402 middleware. The buyer side is
[`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk) and the seller side is
[`@vet402/middleware`](https://www.npmjs.com/package/@vet402/middleware), under one name.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

```bash
npm install vet402
```

Setup guide for each stack: [vet402.com/connect](https://vet402.com/connect).
A free API key: [vet402.com/signup](https://vet402.com/signup). `check` works without one
(60 requests/min per IP, and the first 100 decision and seller-check calls per IP each UTC day are free).

## From the terminal

```bash
npx vet402 check https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search
```

Prints `ALLOW`, `WARN`, `BLOCK` or `UNKNOWN` with the reasons and the public record. Exit code 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error. `--json` prints the full result. No key, no wallet, nothing is paid.

## Seller: lint your own URL in CI

```bash
npx vet402 lint https://staging.example.com/v1/quote
```

One unpaid L0 probe of **your** URL. Does not call vet402.com, does not pay, and does not write the public ledger or score. Exit code 0 pass, 1 fail, 2 unverified, 3 usage error. Optional flags `--pay-to`, `--network`, `--price-amount` and `--price-asset` cross-check the live 402 against your Bazaar listing. Example workflow: [seller-ci](https://github.com/vet402/vet402/tree/main/examples/seller-ci).

## Buyer: check a URL before paying

```typescript
import { check } from "vet402";

const r = await check("https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search");
console.log(r.recommendation); // ALLOW | WARN | BLOCK, or UNKNOWN when vet402 has no record of the URL
```

For a URL on record, `r` also carries `reasonCodes`, `verifiedTerms` (`pay_to`, `amount` and `network` of
the last purchase where content came back), `resourceId`, `evidenceUrl` (the public record),
`retrievedAt` (when check read the decision) and `scoredAt` (when vet402 scored it). A URL without
a record answers `{ recommendation: "UNKNOWN", reason }`. A network error throws an `Error` whose
message starts with `vet402: could not reach`.

## Buyer: pay when the rule passes

```typescript
import { payOrRefuse } from "vet402/buyer";

const payee = "0x..."; // the payTo in the seller's 402
const account = yourSigner; // a signer, see the payOrRefuse section of the @vet402/sdk README
const resource = "https://api.example.com/v1/quote"; // the URL you pay for
const r = await payOrRefuse({ payee, resource, amountUsd: 0.01, fetch, account, network: "base-sepolia" });
// r.status is "paid" after the checks pass. "refused" stops before a signature, with r.decision.reason_codes.
```

`vet402/buyer` re-exports everything public from `@vet402/sdk` (`payOrRefuse`, `SpendGuard`,
`createVouchClient`, ...) plus `check`. The full `payOrRefuse` contract is in the
[`@vet402/sdk` README](https://github.com/vet402/vet402/tree/main/packages/sdk#readme).

## Seller: gate a paid route

```typescript
import { createTrustGate } from "vet402/seller";

const payerAddress = "0x...";
const gate = createTrustGate({ apiUrl: "https://vet402.com/api/v1", apiKey: process.env.VOUCH_API_KEY! });
const decision = await gate.evaluate(payerAddress); // decision.action: "allow" | "warn" | "block"
```

`vet402/seller` re-exports everything public from `@vet402/middleware`. The Express, Next.js and
Hono adapters stay at `@vet402/middleware/express`, `/next` and `/hono` (install `@vet402/middleware` to import them).

## Links

- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [API docs](https://vet402.com/docs/api)
- [Source and issues](https://github.com/vet402/vet402)

## License

MIT
