# Quickstart

Check an x402 seller before paying. No API key and no wallet are required for the check. Without a key, the first 1,000 calls per IP each UTC day are free. Nothing on this page is paid. A result is a measurement of purchases vet402 made. It is not a guarantee that the next call will deliver.

## 1. Check with curl

```bash
curl -sL 'https://vet402.com/api/v1/check?url=https://llm.gedx402.com/v1/chat/code'
```

Read `recommendation` (`ALLOW`, `WARN`, or `BLOCK`), `delivery`, and `evidence_age`. `delivery` is what came back on vet402's own paid requests. `evidence_age` is how old the last delivery is. Compare `verified_terms` with the 402 you are about to sign.

The same record is `check_x402_seller` on the hosted MCP server.

## 2. Check from the vet402 package

```bash
npm install vet402
```

```typescript
import { check } from "vet402";
const r = await check("https://seller.example/api/endpoint");
if (r.recommendation !== "ALLOW") throw new Error(`vet402: ${r.recommendation}`); // WARN, BLOCK or no record
```

`check()` returns `recommendation`, `reasonCodes`, `verifiedTerms`, `resourceId`, `evidenceUrl`, `retrievedAt`, and `scoredAt`. It does not return `delivery` or `evidence_age`. For those fields, use the curl above or MCP.

## 3. Hosted MCP

```json
{ "mcpServers": { "vet402": { "url": "https://vet402.com/mcp" } } }
```

No API key. Without a key, calls to tools other than `check_x402_seller` count toward the first 100 free calls per IP each UTC day. `tools/list` returns these tools, in this order:

1. `find_x402_sellers`
2. `check_x402_seller`
3. `check_after_payment`
4. `gateway_pay_plan`
5. `check_my_x402_endpoint`
6. `check_payment_proof`
7. `check_8004_agent`
8. `check_nearai_attestation`
9. `check_concordium_agent`
10. `get_purchase_receipts`
11. `safe_pay_plan`
12. `request_payment_approval`
13. `get_payment_approval`
14. `check_github_repo`

`request_payment_approval` and `get_payment_approval` are not read-only: they open a payment request for a human and return the header that human signed. The other tools read records.

Install notes: [llms-install.md](../llms-install.md). Field reference: [https://vet402.com/docs/mcp](https://vet402.com/docs/mcp).

## 4. A decision with an API key

Seller check (`GET /api/v1/check`) does not spend the monthly cap. A decision sent with a valid API key does. On the Free plan, the first 1,000 decision calls per account each UTC day are free and spend none of it. Create a key at [https://vet402.com/signup](https://vet402.com/signup). The cap and the calls that spend it are on [https://vet402.com/pricing#pricing-quota](https://vet402.com/pricing#pricing-quota).

Resolve a URL, then read the payer decision:

```bash
curl -sL --get --data-urlencode 'q=https://llm.gedx402.com/v1/chat/code' \
  https://vet402.com/api/v1/resolve
```

Pass the `resource_id` from that JSON to `GET /api/v1/resources/{resourceId}/decision?role=payer`. Without a key, that route is limited per IP. With a key, one call spends one unit of the monthly cap, after the free decision calls of the UTC day on the Free plan.

## 5. After you paid

`check_after_payment` and `POST /api/v1/after-pay` read the transaction your wallet already sent. vet402 does not refund that payment. Steps: [https://vet402.com/docs/after-payment](https://vet402.com/docs/after-payment).

## 6. How to read the answer

One counted delivery can be `ALLOW`. The constraints, which delivered share to read first, and why `resolvedVerdicts` can be 0 are on [https://vet402.com/how-verdicts-work](https://vet402.com/how-verdicts-work).

Connect options (curl, the package, MCP): [https://vet402.com/connect](https://vet402.com/connect).
