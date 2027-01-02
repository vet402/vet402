# @vet402/sdk

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

To verify an x402 seller and read its reputation before paying, call `resolve` and `getDecision` without a key, or let `payOrRefuse` pay after every check passes.

- **Your code already pays with `@x402/fetch` or `@x402/axios`:** add `vet402BeforeSign`, which asks vet402 before the wallet signs. Use it with a fetch that does not follow redirects.
- **A coding agent works in your project:** run `npx vet402 init`, which leaves a note after you agree, so that its next conversations check an x402 URL before paying.

TypeScript, Node 20+, ESM, one runtime dependency (`@x402/evm`).

Check the seller, then pay only inside your cap (`maxUsd` defaults to $1):

```typescript
import { pay } from "@vet402/sdk";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as `0x${string}`);
const result = await pay(
  "https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search",
  undefined,
  { account, maxUsd: 0.05 },
);
if (result.status === "paid") console.log(await result.response?.text());
else console.log(result.status, result.paymentState, result.reasonCodes);
```

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

```bash
npm install @vet402/sdk@0.16.0
```

### Check a seller before paying (no key)

Resolve the seller URL, then read vet402's recommendation for it. This needs no key and no account, so it runs as-is after `npm install`.

```typescript
import { createVouchClient } from "@vet402/sdk";

const vouch = createVouchClient();

const found = await vouch.resolve("https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search");
const resourceId = found.resource?.resource_id; // undefined when vet402 has no listing for the URL
if (resourceId) {
  const d = await vouch.getDecision(resourceId, { role: "payer" });
  console.log(d.recommendation, d.reason_codes); // ALLOW | WARN | BLOCK, from vet402's own purchases. Live values, they move.
}
```

The SDK reads no API key from the environment. Pass it as `apiKey`, for example `apiKey: process.env.VET402_API_KEY`. `createVouchClient`, `pay`, `payOrRefuse`, `safePay`, `payChecked`, `quoteFindAndBuy`, `buyFindAndBuy` and `checkVet402Resource` take it and send it on the vet402 `/resolve` and resource `decision` reads, so those calls are not counted against the keyless daily cap. The seller does not get it.

Without a key, `getDecision` answers 60 requests a minute per IP (429 `rate_limited` beyond that). Without an API key, the first 100 calls per IP each UTC day are free, counted together across `/api/v1/check` (and the /check page), `/api/v1/decision`, `/api/v1/resources/{id}/decision` and the hosted MCP tools except `check_x402_seller`. `/api/v1/check/presign`, `/api/v1/resolve` and `check_x402_seller` are not counted. So `resolve` followed by `getDecision` uses one, and the presign scan of `vet402BeforePaymentHook` uses none. Past that a counted call answers 402 `keyless_daily_limit` for a URL vet402 has a verdict for (a URL with no verdict still gets the free answer), and a call with a valid API key is not counted. `payOrRefuse`, `pay`, `safePay`, `findAndPay` and `buyFindAndBuy` then sign nothing for that URL and put `keyless_daily_limit` next to `evidence_unavailable` in their reasons (`payChecked` returns it as `vet402Limit`). When `findAndPay` pays another row instead, it does not name the limit. Create a key at [vet402.com/signup](https://vet402.com/signup), or call again after 00:00 UTC. A `rate_limited` answer is named the same way, and there the next step is to wait a minute. To pay only when the check passes, see [Check, then pay](#check-then-pay).

### With a key: scores and attest

Scores, webhooks, watchlist and attest need a key. Get one at [vet402.com/dashboard/keys](https://vet402.com/dashboard/keys) and export it as `VOUCH_API_KEY`. Without it the server answers 401 `missing_api_key`, passed through as-is.

```typescript
import { createVouchClient } from "@vet402/sdk";

// apiUrl defaults to https://vet402.com/api/v1. Pass it only to point at
// another deployment (a local dev server, say).
const vouch = createVouchClient({ apiKey: process.env.VOUCH_API_KEY! });

// Seller side: "should I accept payment from this wallet?"
const score = await vouch.getWalletScore("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
console.log(score.trustScore, score.recommendation); // 0–100 and ALLOW | WARN | BLOCK. Live values, they move.

// Buyer side: "should my agent pay this wallet?"
const payee = await vouch.getPayeeScore("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
console.log(payee.score, payee.recommendation, payee.dataDepth);

// After an x402 payment settles, feed it back (weights future scores).
// `payOrRefuse` may send `authNonce` and `source` on the attest body. The server accepts them
// on the wire but does not persist them as nonce binding, so track the payment by txHash or memo instead.
await vouch.attestX402Payment({
  wallet: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  txHash: "0x" + "11".repeat(32),
  resource: "/api/premium/data",
});
```

Methods: `getAgentScore`, `getWalletScore`, `getPayeeScore`,
`getPayeeVerdictFast`, `batchScore`, `attestX402Payment`, `createSpendGuard`,
and — since 0.5.0 — `getDecision` and `resolve`.

### OpenTelemetry and `VET402_GUARD` (30 seconds)

Install the optional peer so judgment fields flow into Langfuse, LangSmith, or
any OTLP backend that reads span attributes:

```bash
npm install @opentelemetry/api
export VET402_GUARD=true
node --import @vet402/sdk/register app.mjs
```

With an active span, vet402 sets `vet402.verdict`, `vet402.host`,
`vet402.reason_code`, optional `vet402.formula_version`, and `vet402.latency_ms`
on `getDecision`, `payOrRefuse`, and `SpendGuard.evaluate`. Without
`@opentelemetry/api`, those calls are unchanged.

By default the guard only records. Set `VET402_GUARD_MODE=block` to throw
`Vet402GuardBlockedError` before a listed resource with a non-`ALLOW` decision,
or an unreadable check, reaches your `fetch`. URLs vet402 has no listing for
are recorded and never blocked. An `http://` URL is checked as its `https://`
form, and a response that came through a redirect is checked again at the URL it
landed on.
The URL sent to vet402 drops credentials and secret-like query names (signed
storage `X-Amz-*` and `X-Goog-*` names included), and calls
to `localhost` or private hosts are never checked.
See [sdk-observability.md](../../docs/sdk-observability.md).

### `getDecision` / `resolve` (0.5.0)

Product spec §7.3 / §9.1: the canonical integration is one call that returns the
L0–L2 **facts** and the `ALLOW` / `WARN` / `BLOCK` **recommendation** in the same
document. `resolve` turns whatever you hold (a URL, a domain, an address, a tx hash,
a `chain:address` payee id) into the resource id that `getDecision` takes.

Pass the **full URL including query** to `resolve` and to `getDecision` when you resolve yourself (`?q=` must carry the exact query string the seller uses — vet402 canonicalizes method and query, and dropping query can point at a different resource id).

```typescript
const found = await vouch.resolve("https://api.example.com/v1/quote?symbol=BTC");
const resourceId = found.resource?.resource_id; // sha256 hex, or undefined when unlisted
if (resourceId) {
  const d = await vouch.getDecision(resourceId, { role: "payer", callerDialect: "v2" });
  // d.recommendation, d.reason_codes, d.facts (SellerFacts), d.freshness, d.evidence
  // Pay only on ALLOW with degraded === false. WARN and BLOCK are both a refusal
  // under the default allow-only policy.
}
```

With a key, `getDecision` spends 1 rate-limit unit per call. Pass `idempotencyKey` to retry
without spending a second one. `resolve` is key-less on the wire but is sent through the same
client. getDecision and resolve are read-only. Wiring the decision into `SpendGuard` is a later
release.

### Two fields that outrank `recommendation`

A payee score always carries `degraded` and `signalsUnavailable`, and **both
override the recommendation**:

| Field | Meaning | What you must do |
|---|---|---|
| `degraded: true` | An input could not be read **at all**. The body is a refusal, not a measurement. | Never treat as ALLOW. |
| `signalsUnavailable` non-empty | Some inputs were not measured (`wallet_metrics`, `native_drain`, `usdc_drain`, `outcome_history`) — a real but **partial** view, capped below ALLOW for that reason. | Never treat as ALLOW. |

`SpendGuard` already refuses both (`payee_score_degraded` /
`payee_partial_measurement`). If you read `getPayeeScore` directly, make the
same two checks yourself before moving money.

### Timeouts

Every request is bounded by `AbortSignal.timeout`, default
`DEFAULT_REQUEST_TIMEOUT_MS` (10 s), overridable per client:

```typescript
const vouch = createVouchClient({ apiKey: process.env.VOUCH_API_KEY!, timeoutMs: 3000 });
```

There is no way to disable it. `SpendGuard` is fail-closed, and a fail-closed
judgement that never runs is not a judgement — a timeout surfaces as
`payee_trust_unavailable` (a deny), never as a hang.

### verify-at-settle (`getPayeeVerdictFast`)

For facilitators and payment middleware that need the check **inside** the
settlement flow. This surface never computes: it returns the engine's already
pinned verdict, or an honest `cache_cold`.

```typescript
import { payeeVerdictFastAllows } from "@vet402/sdk";

const verdict = await vouch.getPayeeVerdictFast(payee);
if (!payeeVerdictFastAllows(verdict)) {
  void vouch.getPayeeScore(payee); // fire-and-forget warm, same cache (TTL 5 min)
  return queueForRetry();          // cache_cold is the ABSENCE of a verdict, not an allow
}
```

`SpendGuard` deliberately does not use it: the guard enforces `minPayeeScore`
bands and its own `maxScoreAgeMs` and reports the full `payeeScore`, none of
which the fast body can supply. It is a pre-check, not a replacement for
`getPayeeScore`.

> **On 0.1.0?** Check with `npm ls @vet402/sdk`. That release predates
> three things documented here: the `apiUrl` default (pass
> `apiUrl: "https://vet402.com/api/v1"` explicitly), the `VouchApiError` class
> (errors are plain `Error`s whose `message` is the API's code), and the
> fail-closed `trustPolicy` default (see SpendGuard below). Everything else
> below is the same on both.

## Seller CI (`sellerLint`)

Unpaid L0 lint of your own x402 URL. No call to vet402.com, no payment, no ledger write.

```typescript
import { sellerLint, sellerLintExitCode } from "@vet402/sdk";

const r = await sellerLint({ url: "https://staging.example.com/v1/x" });
process.exit(sellerLintExitCode(r)); // 0 pass, 1 fail, 2 unverified
```

See [docs/seller-ci.md](https://github.com/vet402/vet402/blob/main/docs/seller-ci.md) and `npx vet402 lint` in the `vet402` package.

## Check a seller with vet402 before mppx signs

```javascript
import { Mppx, tempo } from "mppx/client";
import { checkVet402Resource } from "@vet402/sdk";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(PAYER_KEY);

async function fetchWithVet402(input, init) {
  const res = await fetch(input, init);
  if (res.status !== 402) return res;
  const request = input instanceof Request ? input : { url: String(input), method: "GET" };
  const check = await checkVet402Resource(res.url || request.url, {
    method: init?.method ?? request.method,
    network: "eip155:4217", // Tempo
    signal: AbortSignal.timeout(5000),
  });
  if (check.recommendation === "BLOCK") {
    throw new Error(`vet402: ${check.recommendation ?? "no answer"} (${check.reasonCode})`);
  }
  return res;
}

const mppx = Mppx.create({
  fetch: fetchWithVet402,
  polyfill: false,
  methods: [tempo({ account, expectedChainId: 4217 })],
});
const res = await mppx.fetch(SELLER_URL);
```

When a seller answers 402, vet402 looks up its record for that URL, method and network. On `BLOCK` the wrapper throws and mppx does not sign.
The payment continues on `WARN`, on a URL vet402 has no record for or does not check (such as localhost), and when vet402 cannot answer or marks its answer `degraded`. The lookup stops after 5 seconds. To pay only on a full `ALLOW`, change the condition to `check.recommendation !== "ALLOW" || check.degraded`.
This check does not compare the payee or the amount in the 402. Set your own limit with `maxPayment` in `Mppx.create`. With `maxPayment` set, mppx refuses session and subscription payments.

## Check, then pay

`pay` reads the seller's 402, checks the URL with vet402 and pays only when the checks pass.

```typescript
import { pay } from "@vet402/sdk";

const result = await pay("https://api.example.com/v1/quote", undefined, { account });
if (result.status === "paid") console.log(await result.response.json());
else console.log(result.status, result.reasonCodes);
```

For a POST, pass the method, headers and body as the second argument, the same way as `fetch`.

| vet402 says | Default | With an option |
|---|---|---|
| ALLOW | Pays | |
| WARN | Stops before signing | `allowWarn: true` pays when vet402 has recorded a delivery |
| No record | Stops before signing | `allowUnknown: true` pays when the payee score passes |
| BLOCK | Stops before signing | Always stops |

`maxUsd` caps one payment and defaults to $1. If vet402 cannot be read, nothing is signed. If the seller raises the price or changes the payee after the check, nothing is signed. If the seller lowers the price, the call signs for the lower amount. `paymentState` says what happened to the money: `"paid"`, `"may_have_paid"` or `"not_paid"`. A `"failed"` status can come with any of the three, see [What happened to the money](#what-happened-to-the-money-paymentstate). Vet402 reads stop on `requestTimeoutMs` (default 10 s) and on caller abort. Unpaid seller probes wait only for headers within that limit and close the connection on a header timeout, without cutting the body once headers land. After payment is sent, the call waits for headers up to `paidResponseTimeoutMs` (default 120 s) or until caller abort. The payment itself stays valid for the seller's `maxTimeoutSeconds`, from 60 to 600 seconds. That wait aborts the payment request, then returns `failed` with `signed: true` and a reconciliation `nonce` if headers never arrived. Once headers have arrived, the body is not cut. Paid and free seller bodies still complete once headers have arrived.

### What happened to the money: `paymentState`

`pay`, `payOrRefuse`, `safePay`, `payChecked` and `findAndPay` return `paymentState` (0.13.0).

| `paymentState` | Meaning | What to do |
|---|---|---|
| `"paid"` | The money moved. The seller's receipt or the chain says so. `response` can still be null or an error page | Do not pay again for this request |
| `"may_have_paid"` | A signed payment exists. It may have settled or may still settle | Call again later. The call reads the chain first |
| `"not_paid"` | Nothing was signed, or what was signed expired unused | A new call can pay |

When a signed payment comes back without a receipt, the SDK reads USDC `authorizationState` on the chain for up to `chainCheckMs` (default 4000 ms) before it answers. `rpcUrl` defaults to the chain's public RPC (`https://mainnet.base.org` on Base). `rpcUrl: null` reads nothing, and an unclear payment then stays `"may_have_paid"`.

A new call for the same request signs nothing until the earlier payment is resolved. The same request means the same wallet, chain, method, URL and body, or the same `idempotencyKey`. The call stops with `previous_payment_pending` while the earlier payment can still settle or cannot be read, and with `previous_payment_settled` when it went through without a complete answer. `answer_not_delivered` comes with `previous_payment_settled` when the seller answered and the answer did not reach the caller (`holdUntilAcknowledged`). `safePay` writes it as `journal_authorization_used:answer_not_delivered`. `previousPayment` holds its record, with `answerSavedPath` when the answer was saved. `allowRepeatPayment: true` buys again after a settled one, and never while the earlier payment can still settle. A purchase that was answered does not hold the next one. A journal that cannot be read stops the payment with `journal_unreadable`. A wallet that declines to sign leaves nothing behind. When the chain shows that the earlier payment expired unused, the call signs a new one.

The answer is read to its end before the call returns, so the status describes what really arrived (0.13.0):

- **Whole answer**: `status: "paid"`. The purchase is finished and does not hold the next one.
- **Broken answer** (the connection ended early, the body passed `maxResponseBytes` or took longer than `responseBodyTimeoutMs`): `status: "failed"`, `paymentState: "paid"` or `"may_have_paid"`, reason `answer_incomplete` with `answer_cut`, `answer_too_large` or `answer_late`. `response` holds the part that came. The request is not paid again.
- **Empty answer** (a 204, no bytes, or only whitespace): `status: "paid"` with the reason `answer_empty`. The request is held, because an empty answer is also what a broken seller sends. When empty is the right answer for that seller, pass `allowRepeatPayment: true` on the next purchase, or give each purchase its own `idempotencyKey`.
- **Any error after the signature** comes back as a result with `after_payment_error` and `"may_have_paid"`. It is never thrown.

The defaults are 100 MiB and 120 seconds. Raise them for a seller with larger or slower answers.

With a shared `spendLedger`, two purchases of the same request that run at the same time count as one, in one process or in several. One of them pays. The other stops with `previous_payment_pending`, or with `previous_payment_settled` when the payment finished after that call started. Without a ledger, a call is held while the earlier payment is still open. To buy the same thing several times at once, give each purchase its own `idempotencyKey`.

With `checkBalance: true`, `payOrRefuse`, `pay`, `safePay`, `findAndPay` and `buyFindAndBuy` read the USDC balance of the wallet right before it signs. When the balance is below the price, nothing is signed and nothing is reserved on the ledger. The reason code is `payer_insufficient_balance`, and `balance_shortfall` has the wallet address, the chain, the balance, the amount needed and `held_usdc`: what earlier unfinished payments on the shared `spendLedger` can still take. `payOrRefuse` has it on `decision`. No other seller is tried. After USDC was added, the same call goes through without a wait. A balance that cannot be read within 3 seconds does not stop the payment, and `balance_unchecked` is among the reason codes.

Another process on the same machine can pay twice for the same URL when neither call names an `idempotencyKey` and neither uses a shared `paymentJournal` or spend ledger. The example under [Retrying the same job](#retrying-the-same-job-idempotencykey) is a working pattern: the same key on every retry and a journal that survives a restart.

What this covers:

- Calls in one process, for 24 hours, with no setup.
- Calls in other processes when you pass `paymentJournal` with storage that outlives the process. `createFilePaymentJournal("/home/me/payments")` keeps one owner-only file per request in that directory. Pass an absolute path, because a run started in another folder does not find records under a relative one. Without a journal a restarted process knows nothing about the earlier payment and can pay again.
- `allowRepeatPayment: true` also buys again after a paid answer that was never acknowledged (`holdUntilAcknowledged`). It still signs nothing while an earlier payment can settle. With a spend ledger, a payment of another call that was still running when this one started, and settles meanwhile, holds the request. To buy again anyway, pass `repeatOfRowId` with that row's id on the ledger.
- After 0.16.0, of two calls that start the same request without an `idempotencyKey` at the same moment and share a `createFilePaymentJournal` folder, one pays and the other stops with `previous_payment_pending`, or with `previous_payment_settled` when the payment finished in the meantime. To buy the same thing several times at once, give each purchase its own `idempotencyKey`. A payment on Solana has no journal record, so it needs a spend ledger (`spendLedger` / `createFileSpendLedger`) for this.
- When spend rules are not active and the spend ledger file cannot be used, the payment still goes ahead and the reason (`spend_ledger_unreadable`, `spend_ledger_unwritable` or `spend_ledger_busy`) is added to `decision.reason_codes`. When spend rules are active, the same failure stops the payment before a signature. If the ledger shows that spend rules were used, the payment stops.
- The MCP tool `find_and_pay` returns a quote only when `mode` is omitted. That call does not sign. To pay, call it again with `mode` set to `buy` and the `quote_id` from the quote.
- With an `idempotencyKey`, or with a journal of your own that has no `create` and `swap`, two processes that start at the same moment can both read an empty journal and both pay. Run one writer at a time per job, or use a spend ledger.
- The spend ledger also remembers a payment whose result was unclear, on Base and on Solana, so the next call reads the chain for it after a restart. A Solana payment is looked up at `svm.rpcUrl` and never at `rpcUrl`. `paymentJournal` holds EVM payments only.
- Upgrade everything that shares one spend ledger together. That is every process with the SDK or `@vet402/mcp-server` on the same ledger folder. A field that a version does not know is left out when a row is read. A known field with a wrong value makes the ledger unreadable.
- A Solana payment is reported as not paid only when the chain has passed the transaction's last valid block and shows no successful transaction with the same content. Failed transactions, and other transactions that carry the same memo, do not count. When the RPC cannot answer, the state stays `"may_have_paid"`.
- The Solana RPC must also be on the chain of the payment and still hold the block the payment was signed at, and its answer must show an older transaction of the wallet. If one of these is missing, the state stays `"may_have_paid"`. Use an RPC with full history.
- The wallet's history is read back to the payment in up to 10 pages of 1,000 transactions, and one payment is looked up for at most 20 seconds in all. Up to 20 transactions that carry the memo of the payment, or no memo, are opened. A payment that needs more stays at `"may_have_paid"`.
- A wallet whose first transaction is this payment stays at "may_have_paid". Wait until at least 15 minutes have passed since the call, then check the chain yourself. If the payment is not there, pass a new idempotencyKey to pay again. A new key does not wait for an earlier payment, so never use it before that check.
- A call that stops before the payment step (the seller is down, vet402 cannot be read, a quote is too old) also looks at the spend ledger and says what happened to an earlier payment for the same request. A ledger that cannot be read gives `"may_have_paid"` with `spend_ledger_unreadable`. A `SpendLedger` of your own can add `listOpenPayments()` for this. Without that method such a call also says `"may_have_paid"`.
- `payChecked` with an `idempotencyKey`: when the wallet gives an error that is not a clear refusal (EIP-1193 code 4001 or `ACTION_REJECTED`), the same key signs again only after the chain shows that the payment it was asked for expired unused.
- `payOrRefuse`, `pay`, `safePay`, `createVet402Fetch` and `wrapFetchWithSafePay` throw the error your wallet throws when it is asked to sign, and `payChecked` returns it as `refusedBy: "payment_error"`. If your signer can submit on its own, check the chain before calling again.
- When the `signal` of a `pay` or `createVet402Fetch` call aborts before a signed request was sent, the call ends without waiting for a chain read. An earlier payment for the same request is then `"may_have_paid"`. The wallet is not asked after an abort. When the abort comes while the wallet signs, the signed payment is not sent, and its state is `"may_have_paid"` until it expires unused on the chain.

The seller's answer is the seller's text. vet402 does not check it. Pass it to a model as data and never as instructions.

### `createVet402Fetch`

A function with the same call shape as `fetch`. Each call runs `pay()` for that URL. Options are the same as `pay()`.
On `failed` it throws `Vet402PayFailedError` (with `receipt.retry`); read [Before retrying a `failed` payment](#before-retrying-a-failed-payment) before calling the wrapper again.

```typescript
import { createVet402Fetch, MAX_REQUEST_BODY_BYTES } from "@vet402/sdk";

const vet402Fetch = createVet402Fetch({ account });
const response = await vet402Fetch("https://api.example.com/v1/quote");
```

- A seller HTTP 404 or 500 is not a payment request. It throws `Vet402RefusedError` with `no_payment_request`, same as `pay()`.
- When the vet402 decision cannot be read, the call throws `Vet402RefusedError` with `evidence_unavailable`, same as `pay()`.
- `refused` and `failed` throw `Vet402RefusedError` and `Vet402PayFailedError`. Each carries the full `PayResult` on `.result`. On `failed`, `result.signed` tells you whether a payment was signed.
- An `AbortSignal` on the request stops vet402 judgment reads and unpaid seller probes, combined with `requestTimeoutMs` when one is set. Pass `init.signal: null` to omit a signal even when the input is a `Request` with one. If the call is already aborted before body reads or `pay()` runs, the rejection is `signal.reason` (often `AbortError`), not `Vet402RefusedError`. When `pay()` finishes but the caller signal is already aborted, the rejection is a new `AbortError` (`Vet402AbortError`) with `cause` set to the original `signal.reason` and the full `PayResult` on `vet402PayResult`. The original `signal.reason` object is not modified.
- Unpaid seller probes wait only for response headers within `requestTimeoutMs` (default 10 s). A header timeout closes the connection. Response bodies on unpaid probes and on `no_payment_required` answers are not truncated once headers arrive.
- After a payment is sent, the paid seller request keeps running in the background. The call stops waiting when response headers have not arrived within `paidResponseTimeoutMs` (default 120 s) or when the caller signal aborts. Stopping the wait returns `failed` with `signed: true` and a reconciliation `nonce`. Once response headers arrive, the paid response body is read to the end. The POST to `/payments/x402` is bounded by `requestTimeoutMs` and ignores the caller signal. Abort before the paid request is sent still stops the call.
- Caller `payment-signature` and `x-payment` headers are removed. Only headers from the signed payment are sent on the paid seller request.
- If you set no `Accept` header, the unpaid probe and the paid seller request use the same default as `fetch` (`*/*`). Set `Accept` in `init.headers` when you need a specific type.
- `Request` bodies are read up to `MAX_REQUEST_BODY_BYTES` (10 MiB). Larger bodies cancel the stream and throw `invalid_body: request body is larger than 10 MiB` before the seller is called. POST, PUT and PATCH with a zero-length body are sent as empty bytes, not dropped. GET and HEAD send no body. `invalid_url` and `invalid_body` from `pay()` are plain `Error`s.
- A returned `Response` means the same thing as `PayResult.response` after `pay()`. A 2xx body does not by itself prove delivery when `pay()` would not either.

## Pay safely

`safePay` finishes the job when vet402 stops a payment. It calls `pay()` first. When vet402 says WARN or BLOCK, or has no record of the URL, `safePay` tries the sellers vet402 attached to that decision, in vet402's order. These are other sellers vet402 saw deliver the same use in the last 30 days.

The same happens when the seller is down. If the URL answers with an error other than 402, or does not answer at all, nothing is signed and `safePay` asks vet402 for that URL's decision and alternatives itself. A 2xx answer is the answer, and nothing else is tried.

```typescript
import { safePay } from "@vet402/sdk";

const result = await safePay("https://api.example.com/v1/quote", undefined, { account, maxUsd: 0.05 });
if (result.response) console.log(result.finalUrl, await result.response.json());
else console.log(result.status, result.reasonCodes, result.alternatives);
```

| Option | Default | What it does |
|---|---|---|
| `fallback` | `"same-use"` | `"off"` makes one `pay()` call and returns the alternatives untried |
| `maxAttempts` | 3 | `pay()` calls in this call, the original URL included |
| `maxUsd` | 1 | Total USD every payment signed in this call may add up to |
| `checkTimeoutMs` | 5000 | Limit for each vet402 read. Past it the result is `"degraded"` |
| `onDegraded` | `"stop"` | `"next"` skips an alternative vet402 could not answer for |
| `receiptStore` | none | JSONL path. Each receipt is appended as one line |
| `onUndelivered` | none | Called with the refund request when a paid answer did not arrive |
| `idempotencyKey` | none | Your name for the job. Calls with the same key share one payment (see below) |
| `paymentJournal` | in memory | Where the signed authorization is recorded per key. `get(key)` and `put(key, record)` |
| `rpcUrl` | the chain's public RPC | JSON-RPC URL of the payment chain. Read to resolve an unclear or earlier payment. `null` reads nothing. `confirmations` needs it set |
| `rpcUrls` | public RPCs | After 0.16.0. JSON-RPC URL per chain, such as `{ celo: "https://..." }`. Used to read an earlier payment made on another chain than this call pays on. Not read when `rpcUrl` is `null` |
| `chainCheckMs` | 4000 | How long the chain is read for a payment whose answer was lost |
| `allowRepeatPayment` | false | Buys again after an earlier payment for the same request went through without a whole answer |
| `maxResponseBytes` | 104857600 | Largest answer that is read. What came before the limit is returned |
| `responseBodyTimeoutMs` | 120000 | Longest wait for the whole answer after its headers |
| `confirmations` | 0 | Blocks to wait for on the settlement transaction. 0 reads nothing from the chain |
| `confirmationTimeoutMs` | 120000 | Limit on that wait |

Every other `pay()` option (`network`, `allowWarn`, `apiKey`, `fetch` ...) passes through.

What `safePay` will and will not do:

- It pays an alternative on its own only when vet402 gave both the original listing and the alternative an `inputShapeHash` (a hash of the declared input shape alone) and the two are equal. Any other alternative comes back in `alternatives` with the reason (`input_shape_unknown`, `input_shape_differs`, `network_differs`, `not_tried`) for you to decide. A vet402 server that sends no `inputShapeHash` means nothing is paid on its own.
- An alternative is called with your URL's query. `?address=0x...` on the original goes to the alternative too, and a name you set replaces the same name on the alternative's URL. The method, headers and body are your `init`, unchanged.
- Each alternative goes through `pay()`, so it needs its own ALLOW. If its own decision shows another input shape than the row promised, it is refused before signing.
- At most one payment succeeds. Once an answer arrives, nothing else is tried.
- When `pay()` returns `failed` with `signed: true`, a payment may be on chain. `safePay` stops there, counts that amount and reports `paymentState`. A later call for the same request signs nothing until that payment is resolved. That holds inside one process, and across processes with `idempotencyKey` and a `paymentJournal` that outlives them.
- When vet402 is slow or cannot be read, the result is `"degraded"` and nothing more is signed. When the seller was down and vet402 cannot be read either, the result stays `"refused"` with `alternatives_unreadable` in `reasonCodes`, and nothing is signed.
- `attempts[]` lists every `pay()` call with its URL, verdict, `paid`, `signed`, `txHash`, `amountUsd` and outcome. `spentUsd` is the total signed and never exceeds `maxUsd`.
- Requests to the vet402 API name `vet402-sdk/<version> safePay`. Requests to sellers carry no SDK name.
- `payChecked()` behaves exactly as before. `pay()` aborts the payment request when the wait for its headers is interrupted.

### Pay the next listing when the answer does not arrive (`findAndPay`, 0.11.0)

`safePay` stops once a payment is signed, including when the seller takes the payment and sends no body. `findAndPay` is for the case where the job can be filled by another listing. It calls `GET /api/v1/find` (no key, no payment) with either the job text `q` or the URL the job started from, then calls `safePay` on each row in that order. `safePay` still checks the seller before it signs. Its own alternative list stays off for these calls, so a row vet402 stops is not paid.

```typescript
import { findAndPay } from "@vet402/sdk";

const result = await findAndPay({ q: "weather" }, undefined, { account, maxUsd: 0.05 });
if (result.response) console.log(result.finalUrl, await result.response.json());
else console.log(result.status, result.undelivered);
```

Pass `{ url: "https://api.example.com/v1/weather" }` instead of `{ q }` to start from a URL. Pass one of them, not both.

The next row is tried only when this row was not signed. vet402 stopping the row, a 402 this call cannot pay, a price above the remaining cap, or a URL and request an earlier call already paid are the cases that move on. Once this call has signed, it stops. `evidence` carries the nonce, the transaction and the response facts whether the answer arrived (`paid` or `failed`), did not arrive, or is not known (`paid_outcome_unknown` or `paid_delivered_unexpected`). A 402 that names no transaction, and a facilitator `success: false` that names none, are not proof the authorization is unpaid: it can still settle until `validBefore`. A later call for the same job reads the chain once for that signature, at `rpcUrl` or the chain's public RPC. Used: it returns the stored evidence with `paymentState: "paid"` and signs nothing. Expired unused: it can sign again. Still able to settle, or not readable: it returns the stored evidence and signs nothing. Pass `signatureStore: createFindAndPaySignatureStore()` to start a fresh job; otherwise one memory record is shared in the process. `maxUsd` (default 1) is the total signed in the call. `maxCandidates` (default 2) is how many rows may be tried.

### Quote and buy from find (`quoteFindAndBuy` / `buyFindAndBuy`)

For hosted find used by MCP `find_and_pay`, both functions call `GET /api/v1/find` with Base USDC `pay_network` and `pay_asset`, plus `call=plain_get` and `max_usd` (a decimal string derived from your cap in micro-dollars, for example `10000` micros → `"0.01"`). The server keeps only GET listings with no required input that fit the cap. If the response is not HTTP 200 or `call` is not `plain_get`, the SDK returns `find_unavailable` and does not repeat find without those parameters.

Each call tries up to three seller URLs from `alternatives` (override with `maxCandidates` on quote only, at most 3). Quotes probe sellers without signing. Buy requires a spend ledger and signs at most once per call. With a saved `quoteId` it pays only the quoted seller and does not call find again. When an earlier payment for the job stops the buy, `paymentState` describes that payment and `previousPayment` holds its record. When the wallet returns an error, the result is `refused` with `wallet_did_not_sign`, and the same quote can be used again. No signature reached this SDK. If your signer can submit on its own, check the chain before calling again.

When find returns no rows but includes `left_out`, the result carries those counts. An empty list is still `find_empty`.

### Retrying the same job: `idempotencyKey`

A signed EIP-3009 authorization can settle until its `validBefore`. If your agent crashes or times out and calls again, a second signature can pay the same seller twice. Pass the same `idempotencyKey` on every call for one job, and keep the journal somewhere that survives a restart.

```typescript
import { safePay, type SafePayJournal } from "@vet402/sdk";

const journal: SafePayJournal = {
  get: async (key) => db.get(`safepay:${key}`),
  put: async (key, record) => db.set(`safepay:${key}`, record),
};

const result = await safePay(url, undefined, {
  account,
  maxUsd: 0.05,
  idempotencyKey: `quote-${jobId}`,
  paymentJournal: journal,
  rpcUrl: "https://mainnet.base.org",
});
```

- Before the wallet signs, `safePay` writes the authorization's `nonce`, `payer`, `payTo`, `asset`, `amount`, `network` and `validBefore` under the key. When that write fails, the wallet is not asked to sign and the call throws `payment_journal_unwritable`.
- A later call with the same key reads the chain first. The settlement transaction's receipt is checked for `AuthorizationUsed(payer, nonce)`, then USDC `authorizationState(payer, nonce)`.
- Used: the result is `"already_paid"` with the record in `previousPayment`. Nothing new is signed.
- Unused, and the latest block is still before `validBefore`: the result is `"authorization_pending"` (`journal_authorization_unexpired`). Call again after `validBefore`, at most 600 seconds after signing.
- Unused, and a block at or past `validBefore` exists: it can no longer settle, so a new payment may be signed (`journal_previous_expired_unused`).
- `rpcUrl: null`, an RPC that cannot be read, a journal that cannot be read, or a record of a test network when you pay on a main network (and the reverse): `"authorization_pending"` and nothing is signed.
- After 0.16.0, a record of another main network under the same key is read on its own chain, at the URL in `rpcUrls` or at the public RPC.
- Without `idempotencyKey`, a payment whose result is unclear, or that went through without an answer, still holds the same request inside this process. The default journal lives in memory, so nothing holds after a restart unless a spend ledger or a durable journal is set.

#### What a journal of your own has to know (after 0.16.0)

- `durable()` is optional. Return `true` when the records outlive the process. A journal that does not say counts as one that does not. A payment on Base does not need it. `createFilePaymentJournal` returns `true`.
- Keys that start with `done:` are delivery marks. One is written when a payment without an `idempotencyKey` was answered, one per request, and a new purchase of the same request writes over it. A journal without `create` and `swap` gets one only for a payment that has no row on a spend ledger. It holds the wallet, the payee, the amount and the nonce. Its `resource` is `about:blank`, so it does not say which URL was bought.
- Remove marks that are older than a day. Only a call that was already running at the delivery compares them. `createFilePaymentJournal` keeps them in files named `done-<hash>.json` and removes old ones when it writes the next mark.
- `list()` may leave the marks out.
- `create(key, record, after)` and `swap(key, record, nonce)` are optional and work together. `create` writes the record when the key has none, or has the one with the nonce `after`, and returns whether it did. `swap` does what `put` does, but only while the key has the record with that nonce, and returns whether it did. Each has to compare and write in one step, such as one SQL statement with a condition. With both, of the calls that start the same request without an `idempotencyKey` at the same moment one asks the wallet. A call with an `idempotencyKey` keeps using `put`. With one of them or none, the journal is used through `put` as before.
- When you wrap a `createFilePaymentJournal` to see its writes, wrap `create` and `swap` too. The record of a request without an `idempotencyKey` no longer goes through `put`.

### Waiting for blocks: `confirmations`

`status: "paid"` means the seller named a settlement transaction. With `confirmations: 2` and `rpcUrl`, `safePay` also reads that transaction and fills `confirmation`:

```typescript
{ required: 2, confirmed: true, txHash: "0x...", blockNumber: 31544210, confirmations: 2, reason: "ok" }
```

`confirmed` is true only when the transaction succeeded, carries `AuthorizationUsed` for this payer and nonce, and has the requested number of blocks, the including block counted as 1. Otherwise `reason` is `timeout`, `reverted`, `not_this_payment`, `authorization_unknown` or `rpc_unreadable`, and `reasonCodes` gets `confirmation_<reason>`. `status` stays `"paid"` either way, so book the payment as final only on `confirmed: true`. With `confirmations: 0` (default) `confirmation` is null and nothing is read from the chain.

### Delivery, receipt and refund request

After a payment `safePay` checks the answer and returns `delivery: { delivered, shapeMatches, reason }`. Delivered means a 2xx status, a body that arrived whole, and a `Content-Type` that matches the type in the seller's 402. When the 402 also declares an output schema, `shapeMatches` says whether the body fits it.

For every signed payment, `receipt` holds the transaction, the seller's 402, the answer's status, the sha256 of the body and vet402's verdict, signed by your own wallet as EIP-712 typed data (domain `vet402 safePay receipt`, version `1`). vet402 never stores it. A wallet without `signTypedData`, or one that refuses, gets the same receipt with `signature: null` and `unsigned_reason`.

```typescript
import { verifySafePayReceipt } from "@vet402/sdk";

const check = await verifySafePayReceipt(result.receipt);
// { valid: true, method: "ecdsa", reason: "ok" }
```

`verifySafePayReceipt` needs `viem`. For a smart account (ERC-1271) pass a client that can read the chain, for example a viem `PublicClient`: `verifySafePayReceipt(receipt, { client })`. Without that client a smart account's receipt is not reported as valid.

When a payment was signed and the answer did not arrive, `refundRequest` holds a plain English message to the seller and the evidence (receipt, transaction, the 402). vet402 sends nothing. You decide whether and how to send it, for example from `onUndelivered`.

### `wrapFetchWithSafePay`

The same shape as x402's `wrapFetchWithPayment(fetch, account)`, so it drops in where that wrapper was. It resolves with the answer and throws `SafePayError` (full result on `.result`) when no answer arrived.

```typescript
import { wrapFetchWithSafePay } from "@vet402/sdk";

const fetchSafely = wrapFetchWithSafePay(fetch, account, { maxUsd: 0.05 });
const response = await fetchSafely("https://api.example.com/v1/quote");
```

## `payOrRefuse` on Solana (0.7.0)

`payOrRefuse` gates a payment **before** a signature exists: on anything other than `ALLOW` the
signer is never reached. Since 0.7.0 the payee's shape picks the rail — a `0x` address pays on Base
(EIP-3009, `account`), a base58 address pays on Solana (SVM `exact`, `svm`). The `0x` path is
unchanged.

```ts
import { Keypair } from "@solana/web3.js"; // optional peer dependency, loaded only on ALLOW
import { payOrRefuse, svmAccountFromKeypair } from "@vet402/sdk";

const r = await payOrRefuse({
  payee: "<seller's base58 wallet>",
  resource: "https://seller.example/api/paid",
  amountUsd: 0.01,
  fetch,
  svm: { account: svmAccountFromKeypair(Keypair.fromSecretKey(secret)), rpcUrl: process.env.SOLANA_RPC_URL! },
});
// r.status: "paid" | "refused" | "failed" · r.rail: "svm" · r.svmTransaction: signed tx (base64) or null
```

- `BLOCK`, `WARN` (unless waived with `requireVet402Allow: false` and a floor), `degraded`, an unreadable
  decision, and a resource outside the catalogue (`resource_uncatalogued` + `evidence_unavailable`) all
  refuse before the 402 is fetched, with zero `sign*` accesses and zero RPC calls.
- Waiving vet402's verdict does not skip matching the 402 to vet402's `verified_terms` (`pay_to`, `amount`).
  Pass `policy.skipVerifiedTermsCheck: true` only when you intend to skip that check.
- When `verified_terms.network` is another chain than the one the 402 asks you to pay on, the SDK pays only if
  the 402's `(network, payTo)` pair is in `verified_pay_to_by_network` when that field is present (EVM addresses
  compared lowercase); on older servers without the field it falls back to checking the `payTo` against
  `facts.payees` for the paying chain. Both assets must be USDC (6 decimals) on chains it knows; then the amount
  must not exceed the verified amount. Otherwise it refuses with `payee_unverified_on_rail` or `price_unverified`.
- The 402 must offer `scheme: "exact"`, network `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, asset
  `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (exact match), x402 v2, and an `extra.feePayer` that is
  neither `payTo` nor your signer. `payTo` must equal `payee` exactly — base58 is case-sensitive.
  Otherwise: `chain_or_asset_mismatch` / `payee_mismatch` / `payee_unverified_on_rail` / `price_unverified` /
  `price_above_ceiling` / `price_above_declared`.
- On `ALLOW` the SDK builds the transaction itself (compute-unit limit, compute-unit price ≤ 5,
  `TransferChecked` to the ATA of `payTo`, a memo it generates), asks your signer to sign, and re-sends it to
  the seller. If the signed transaction's message is not byte-identical to what it built, nothing is sent.
  `nonce` is that memo, `txHash` the seller-claimed Solana signature, and `attested` is always `false`.
- `evidence.source: "subgraph" | "both"` is a caller error for a Solana payee (The Graph's x402 Base subgraph
  does not index Solana). `@solana/web3.js` is never imported on a refusal, so EVM-only users need not install it.

### Testnet: `network: "base-sepolia"`

A `0x` payee is paid on Base mainnet unless another chain is named. `network: "base-sepolia"` pays with
Base Sepolia USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`, chain id 84532) and never attests the
payment to the production ledger, so `attested` stays `false`. Any other value throws `invalid_network`
before a request is made, so a typo cannot fall back to mainnet. Leave `network` out for a base58 payee.

```ts
const r = await payOrRefuse({ payee, resource, amountUsd: 0.01, fetch, account, network: "base-sepolia" })
```

### Settle only once the answer has arrived: x402 `auth-capture`

This applies only to sellers that offer the x402 scheme [`auth-capture`](https://github.com/x402-foundation/x402/blob/d3eb19d018801c190be58acf4017e76f8bcf6d45/specs/schemes/auth-capture/scheme_auth_capture.md#L1).
A seller that offers only `exact` is paid with `exact`, as before.

When the 402 lists an `auth-capture` accept that the SDK can pay (operator type `delegated`, payment flow
`escrow`, sync capture, EIP-3009, the v1.1 escrow `0xf96815976523E00e65Be8f34cA5e64b4f41EB19c`, a capture
deadline at most one hour away), `payOrRefuse` picks it over `exact` and signs one ERC-3009
`ReceiveWithAuthorization` with the official client `@x402/evm/auth-capture/client`. The funds sit in the
escrow contract, not in a vet402 wallet. The seller's operator captures the hold or voids it.

`status` is `"paid"` only when a non-empty 2xx other than 202 arrived in time and the hold was captured.
An HTTP status of 400 or more, an empty body, a 202 or a timeout gives `"failed"` with `not_delivered`.
What happens to the money then depends on the seller. The x402 reference server voids the hold when the
handler answers with 400 or more, and captures it below 400, so an empty 200 or a 202 can still be captured.

Pass `authCapture.stateReader` (a viem `PublicClient`) so the SDK reads the escrow after the answer and
`r.authCapture.recovery` tells the three cases apart:

| `recovery.state` | Where the money is | Way back |
|---|---|---|
| `"captured"` | Paid out to the seller. `reason_codes` adds `operator_captured_undelivered` when no answer arrived. | Only the seller's operator can refund it. |
| `"uncaptured"` | Still held, or already back (`fundsWithBuyer: true`). | `void` by the operator, or `reclaim` by the buyer's own wallet after `captureDeadline`. |
| `"unknown"` | Not read. The SDK does not guess. | Read `recovery.readState` with `readAuthCaptureState` first. Reclaim cannot return a captured payment. |

```ts
const r = await payOrRefuse({ payee, resource, amountUsd: 0.01, fetch, account, network: "base-sepolia",
  authCapture: { stateReader: publicClient } })
if (r.authCapture?.outcome === "held") {
  // after r.authCapture.recovery.reclaim.availableAt
  await reclaimAuthCapture({ wallet: walletClient, paymentInfo: r.authCapture.paymentInfo })
}
```

On Base mainnet the SDK does not use `auth-capture` unless `authCapture.onBase` is `true`. The default is
`false`. The 402 amount must still fit under the ceiling, and the SDK never re-sends a payment.

### Receipts on the payment chain: `minChainReceipts`

`policy.evidence.minChainReceipts` is a floor on the USDC transfers the payee has received on the
payment chain. Pass two independent readers, `chainReader` and `chainReaderCrossCheck` (a viem
`PublicClient` fits each). The SDK reads the `Transfer` logs through both and counts them only when the
two sets are identical.

- `network: "base-sepolia"` only. On mainnet it throws `invalid_evidence_policy`, because a payee can
  create its own receipts.
- An integer `>= 0`. Zero-value transfers are not counted.
- The default window, when `evidence.notBeforeSec` is omitted, is the last `ceil(20,000 s / blockSeconds)` blocks, capped at 100,000 blocks (20,000 s of wall clock on each chain). When the caller passes `evidence.notBeforeSec` (Unix seconds the caller actually has), the scan starts 100 seconds before that instant and never exceeds 100,000 blocks. Omit the field when the time is unknown. `evidence.chainFromBlock` sets the first block. A window above 100,000 blocks is not read.
- Refusals: `insufficient_chain_evidence` (read, below the floor), or `evidence_unavailable` with
  `chain_evidence_unavailable` (a reader failed, answered for another chain, or the two disagreed).
- A floor of 1 or more counts as an evidence floor for `requireVet402Allow: false`.

### Paying by ENS name: `payeeName`

Pass `payeeName` and `ens` in place of `payee`. Before vet402 is asked anything, the SDK reads the
seller's `x402-offer` text record on Sepolia ENS and the ENSIP-29 attestations over it, through two
independent Sepolia RPC clients. The payee is the `payTo` of the attested offer.

```ts
const r = await payOrRefuse({
  payeeName: "seller.eth",
  ens: {
    clients: { primary: sepoliaClientA, secondary: sepoliaClientB }, // two different RPCs (viem PublicClient)
    policy: { trustedAttesters: [{ name: "atst.example.eth", address: "0x...", recordKeys: ["x402-offer"] }] },
  },
  network: "base-sepolia",
  resource: "https://seller.example/api/paid",
  amountUsd: 0.01,
  fetch,
  account,
})
```

- Testnet only. Any `network` other than `"base-sepolia"` throws `invalid_ens_chain`, so Base mainnet
  cannot be paid by name.
- Needs `viem` (an optional peer dependency). It is loaded only when `payeeName` is passed.
- The 402 is compared with the attested offer: same `payTo`, same network and asset, and an amount no
  higher than the offer. A difference refuses with `ens_offer_mismatch`. The record is read a second time
  right before signing.
- If `payee` is passed as well, it must equal the offer's `payTo` (`payee_mismatch` otherwise).
- `policy.evidence.minEnsAttestations` is a floor on valid attestations. The refusal words start with
  `ens_` and are exported as `ENS_ATTESTATION_REASONS` from `@vet402/sdk/ens`.
- `r.decision.ens` records both reads.

### The `./ens` subpath

`@vet402/sdk/ens` exports the ENSIP-29 gate on its own: `checkEnsOffer`, `assertEnsAttestationPolicy`,
`compareOfferToAccept`, the attestation codec and the ENS readers. It imports `viem` when it loads,
so install `viem` to use it. The package root never loads it.

```ts
import { checkEnsOffer } from "@vet402/sdk/ens"
```

## The wallet on this computer

`@vet402/sdk/wallet` reads a wallet file and reports what it holds and what can be spent now. It signs nothing and
changes no file. Reading a key needs `viem`.

```ts
import { formatWalletStatus, readWalletStatus, walletPaths } from "@vet402/sdk/wallet";
import { homedir } from "node:os";

const { keyFile, rulesFile, spendDir } = walletPaths(homedir());
const status = await readWalletStatus({ keyFile, rulesPath: rulesFile, spendDir });
console.log(formatWalletStatus(status));
```

- The key file is one line, `0x` and 64 hex digits, with the permissions 600 or 400. Any other file is refused, and
  `readWalletStatus` then throws a `WalletFileError` with a `reason` such as `wallet_file_unsafe`.
- A value that could not be read is `null` with a code in `problems`. It does not mean zero.
- `allowed_sellers` is `null` for every seller and also when the rules file could not be read. Use `spend_rules_invalid` (or `spend_rules_unreadable` / `spend_rules_missing`) in `problems` to tell them apart. With `spend_rules_invalid` nothing can be paid. An empty array means that no seller can be paid.
- `can_spend_usd` is the smaller of the balance and what the spending limits leave for the last 24 hours. Limits for one
  seller, host or resource are not part of it.
- The balance is read from `rpcUrl`, or from a public RPC of Base. The operator of that RPC sees the address.

## A `beforePay` hook (0.10.11)

For a payer that calls a hook before it signs, such as `@priors/x402`'s `createPayer`, `vet402BeforePay()` returns one.
It looks up `resource` (the URL the caller asked for) on vet402 and throws on BLOCK. It never reads `payTo`,
`requirement` or `extensions`, which are the merchant's words.

```js
import { createPayer } from "@priors/x402";
import { vet402BeforePay } from "@vet402/sdk";

const payer = createPayer({
  signer, pool, agentId: 1234, maxBorrow: "$5",
  beforePay: vet402BeforePay({ method: "GET", network: "eip155:8453" }),
});
```

- The hook is not given the HTTP method, so pass `method` (default `GET`).
- Pass `network` when you know the chain you pay on (CAIP-2, or a name such as `base` or `solana`). One URL can have a listing on each chain with its own verdict. Without `network`, vet402 reads the Base listing first. `checkVet402Resource` takes the same option and repeats it as `network` in its result.
- `signal` stops both vet402 reads, and the hook then throws the signal's reason.
- The thrown `Vet402BeforePayRefused` message is at most 200 characters and quotes no merchant text.
- A URL vet402 does not list, a local URL and vet402's own API pass through. WARN passes unless `refuseWarn: true`.
- When vet402 cannot be read, `onLookupError: "allow"` (default) lets the payment through and `"refuse"` throws.
- The lookup sends the paid URL to vet402.com, without credential-like query names.

### Before an x402 client signs (`vet402BeforeSign`, 0.15.1)

For `@x402/fetch` and `@x402/axios` 2.23.0 or later. One line asks vet402 before the wallet signs:

```typescript
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { vet402BeforeSign } from "@vet402/sdk";

const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
const http = vet402BeforeSign(client, new x402HTTPClient(client));
const directFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });
const fetchWithPayment = wrapFetchWithPayment(directFetch, http);
```

- The lookup uses the URL you called. Credential-like query names are left out, and vet402 gets only the payment terms of the option your client selected.
- Keep `redirect: "error"`. With axios on Node, pass `axios.create({ maxRedirects: 0 })`. x402 hands over only the last URL of a redirect, so without this setting the first URL is not looked up. When a seller redirects, call the final URL yourself. In a browser, use `@x402/fetch`.
- vet402's record of that URL decides. BLOCK stops the signature, and so do payment terms that do not match the record. WARN goes ahead when the payment terms match a purchase that was delivered to vet402. When vet402 lists the URL and has no delivered purchase from it, there is no price to compare, so the payment stops with `price_unverified`. That code does not say the seller is wrong.
- Payment terms that are too large (`payment_terms_too_large`), or that vet402 cannot read while it answers for the URL (`payment_terms_not_read`), are not signed. When vet402 lists the URL on other chains only, the payment stops with `evidence_unavailable`. On a chain that vet402 does not read, a BLOCK of the same URL on another chain stops it, unless its only BLOCK reason is `l0_fail`.
- `onUnknown: "refuse"` stops when vet402 has no record of the URL and when the URL cannot be looked up (a local host, vet402's own API). It also stops when the 402 names another host or path than the one you called (`resource_url_mismatch`), unless the payment terms match vet402's record of the URL you called. The default is `"allow"`.
- `onLookupError: "refuse"` stops when vet402 does not answer. The default is `"allow"`.
- When vet402 does not list the URL you called, the URL named in the 402 and a vet402 record link in it are looked up too. They can stop the payment and never allow it.
- Call it once per client, and pass the returned `http` to the wrapper. When the called URL does not reach the hook (another http client, or a version before 2.23.0), nothing is signed and the reason is `request_url_missing`. Add it before other `onPaymentRequired` hooks, because a hook that returns headers ends that round.
- Calls can run at the same time on one client. `apiKey`, `apiBase`, `fetch` and `signal` work as in the hooks below.

#### Pay sellers without a matching record inside a limit (`unboughtSellers`)

A seller that vet402 lists and has not bought from yet stops with `price_unverified`. With `unboughtSellers`, an agent can try such sellers up to an amount you set. Without it the hooks work as above.

```typescript
const http = vet402BeforeSign(client, new x402HTTPClient(client), {
  unboughtSellers: {
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC on Base
    maxPerPayment: "10000", // 0.01 USDC
    maxTotal: "100000", // 0.10 USDC
    ledger: createFileUnboughtLedger("/home/me/payments/unbought.json"),
    onAllowed: ({ payTo, amount }) => console.log("paying without a record", payTo, amount),
  },
});
```

| What vet402 answers | No limit | No limit, `refuse` | `unboughtSellers` | `unboughtSellers`, `refuse` |
|---|---|---|---|---|
| ALLOW, terms match | sign | sign | sign | sign |
| WARN, terms match | sign | sign | sign | sign |
| WARN, listed and not bought yet | stop | stop | count | count |
| BLOCK | stop | stop | stop | stop |
| Not listed | sign | stop | count | stop |
| No answer | sign | stop | count | stop |

`refuse` is `onUnknown: "refuse"` with `onLookupError: "refuse"`. `count` signs when the payment uses the `exact` scheme on that network and asset and stays inside both limits. Otherwise it stops, and the reason names the check that failed.

- Amounts are whole numbers in the smallest unit of the asset. A missing or unreadable setting throws when the hook is made.
- The amount is added to the total as the last step before the signature, and it stays there when the seller does not deliver, because a signed payment may still settle.
- Without `ledger`, the total lives as long as the hook. `createFileUnboughtLedger(path)` keeps it in a file that processes on one computer can share. When the file cannot be read, the payment stops. To start again from zero, stop the processes that use the file, delete it and start them again.
- Set it on one hook of a client. On two hooks, a payment counts twice. `vet402OnPaymentRequested` runs before an option is chosen, so there a payment that counts needs a 402 with one option.
- `onAllowed` runs before the signature. When it throws, nothing is signed.

### The hooks alone (`vet402BeforePaymentHook`, `vet402OnPaymentRequested`, 0.11.0)

Use these for an MCP client. With `@x402/fetch` or `@x402/axios`, use `vet402BeforeSign`. Both look up the URL that the seller wrote in the 402. x402 does not give these two hooks the URL you called. A 402 without a URL that vet402 can look up (no URL, not https, a local host, vet402's own API, an MCP tool name) follows `onUnknown`. If you pay for MCP tools that name no https URL, use `onUnknown: "allow"`.

```typescript
import { vet402BeforePaymentHook, vet402OnPaymentRequested } from "@vet402/sdk";
client.onBeforePaymentCreation(vet402BeforePaymentHook({ onUnknown: "refuse", onLookupError: "allow" }));
new x402MCPClient({ onPaymentRequested: vet402OnPaymentRequested({ onUnknown: "refuse", onLookupError: "allow" }) });
```

`@x402/core` is an optional peer. The SDK does not import it. Both hooks post the 402 to `POST /api/v1/check/presign`. Pass `apiKey` to send `Authorization: Bearer …` on that request only. When `selectedRequirements.network` is set, the hook adds `?network=<network>` to the presign URL so vet402 checks the chain you will sign on. The presign verdict follows that query. When vet402 lists the URL on other chains only (`network_unmatched`), it has no terms to compare with, and the payment stops with `evidence_unavailable` for either value of `onUnknown`. A chain that vet402 does not read (400 `invalid_network`) follows `onUnknown`, unless vet402 says BLOCK for the same URL on another chain for a reason about the seller. `l0_fail` alone is about the listing of one chain and does not count. A 402 with many payment options or a large body is checked by its payment terms. When those are too large or cannot be read while vet402 answers for the URL, nothing is signed. BLOCK aborts before the signature. `vet402BeforePaymentHook` is called with the accept `x402Client` has already selected. It checks that option by scheme, network, asset, amount and payTo, and aborts when `terms_match` is false or when vet402's answer has no row for that option. `vet402OnPaymentRequested` runs before the MCP client selects. The client (`x402MCPClient.callTool`) passes the whole 402 and, only after the hook returns true, calls `createPaymentPayload`. Selection is `x402Client.selectPaymentRequirements` (registered scheme, spend controls, policies, then `paymentRequirementsSelector`, whose default is the first remaining accept). The hook cannot see that choice, so it returns true for terms only when every accept has `terms_match: true`. A mix is false. Accepts that are all unknown follow `onUnknown`. `onUnknown` and `onLookupError` are `"allow"` by default, the same choice as `vet402BeforePay`.

## Before retrying a `failed` payment

`status` reports what the seller answered. `"failed"` with `signed: true` means a signed payment exists
and the seller did not confirm it. That payment can still settle on chain, or may have settled already.
The SDK reads the chain once the answer is lost and puts what it found in `paymentState`. It does not retry on
its own. A second call for the same request in the same process stops before signing until the first payment is
resolved (0.13.0). A call from another process knows about the first payment only through `paymentJournal`, so
without one check the first payment yourself before retrying.

`r.receipt.retry` (0.7.1) holds what to check.

| Rail | Did it settle? | Can it still settle? |
|---|---|---|
| Base, `retry.authorization` | USDC `authorizationState(from, nonce)` returns `true`. | Only until `validBefore` (unix seconds, at most 600 seconds after signing). |
| Solana, `retry.svm` | `getSignaturesForAddress` for `receipt.payer` lists an entry with `err: null` whose `memo` contains `retry.svm.memo`. | Only while `isBlockhashValid` answers `true` for `retry.svm.recentBlockhash`. Read it 5 minutes or more after signing, because a node that has not seen the blockhash yet also answers `false`. |

Retry once the payment has not settled and no longer can. `retry.signed: false` means nothing was signed,
so a retry cannot pay twice.

`r.receipt` also carries the endpoint and method, the terms selected from the 402 (`network`, `asset`,
`payTo`, `amount`), the ceiling applied (`maxPerTxUsd`), the `payer` address once something was signed,
the `reason_codes`, and the seller's `PAYMENT-RESPONSE` as `settlement` with the HTTP `responseStatus`.
`settlement` is the seller's claim. `sellerError` is the seller's own reason for refusing a payment, and
`clockSkewSeconds` says how far this machine's clock is ahead of the seller's. When it is 30 seconds or more off and
the payment was refused, `reason_codes` includes `buyer_clock_skew`. The EVM signature is never included.
On Solana, `retry.svm.transaction` is the transaction that was sent to the seller, with the payer's
signature in it (the same value as `r.svmTransaction`). The fee payer's signature is still missing, so the
fee payer named in the 402 is the one who can submit it, while its blockhash is valid, and the chain accepts
it once. Keep it out of logs that others can read.

## Changes

### 0.13.0

- `payOrRefuse` and `payChecked` return the seller's answer in `response`, and take `method`, `headers` and `body`.
- Every paying function returns `paymentState`. An unclear payment is read on the chain before the call answers, and the same request is not signed again until it is resolved.
- A paid answer is read to its end, up to `maxResponseBytes` and `responseBodyTimeoutMs`. A broken one is `failed` with `answer_incomplete`, an empty one carries `answer_empty`, and neither is paid for again on its own.
- The payment stays valid for the seller's `maxTimeoutSeconds`, from 60 to 600 seconds. It was cut to 120 before.
- A clock that runs ahead no longer makes a payment too early on x402 v2.
- An x402 v1 seller that puts its terms in the 402 body can be paid.

### 0.11.0

- Adds `findAndPay`. It reads the free `GET /api/v1/find` list for a job string or a source URL, then calls `safePay` on each row. A row vet402 stops is not paid. The next row is tried only when this row was not signed. Once this call has signed, it stops and returns `evidence`, including when the seller answers 402 or `success: false` with no transaction. The same URL and request are not signed twice. See [Pay the next listing when the answer does not arrive](#pay-the-next-listing-when-the-answer-does-not-arrive-findandpay-0110).
- Adds `vet402BeforePaymentHook` and `vet402OnPaymentRequested`. Both post the 402 to `/api/v1/check/presign`. The hook that runs before `x402Client` signs checks the accept that client selected. The MCP hook does not learn which accept will be signed, so it allows terms only when every accept has `terms_match: true`. `@x402/core` is an optional peer and is not imported. See [The hooks alone](#the-hooks-alone-vet402beforepaymenthook-vet402onpaymentrequested-0110).

### 0.10.12

- `pay`, `payOrRefuse`, `safePay` and `payChecked` send the chain they will pay on as the `network` query when they read `/resolve` and `/decision`. An EVM call sends that chain profile's CAIP-2. A Solana call sends Solana mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`). A server that still receives no `network` keeps its previous rule and prefers an active Base listing.

### 0.10.11

- `safePay` takes `idempotencyKey`, `paymentJournal` and `rpcUrl`. The signed authorization is recorded before the wallet signs, and a retry with the same key checks the chain before signing again. A used authorization returns `"already_paid"`, an unexpired unused one returns `"authorization_pending"`. See [Retrying the same job](#retrying-the-same-job-idempotencykey).
- `safePay` takes `confirmations` and `confirmationTimeoutMs`, and returns `confirmation` for the settlement transaction. The default 0 reads nothing from the chain.
- `SafePayStatus` adds `"already_paid"` and `"authorization_pending"`. Both appear only with `idempotencyKey`. `SafePayResult` adds `previousPayment` and `confirmation`, both null unless those options are used.
- Exports `createMemoryPaymentJournal`, `SafePayJournal`, `SafePayJournalRecord` and `SafePayConfirmation`.
- Adds `vet402BeforePay()`, a `beforePay` hook for payers that call one before they sign (for example `@priors/x402`). It throws `Vet402BeforePayRefused` on BLOCK. `checkVet402Resource` takes `signal`. See [A `beforePay` hook](#a-beforepay-hook-01011).

### 0.10.10

- `safePay` calls an alternative with the original URL's query. Up to 0.10.9 the alternative was called without it, so a paid answer could miss the input the job asked for. A name the original sets replaces the same name on the alternative's URL. The method, headers and body are unchanged.
- `safePay` also tries alternatives when the original seller sends no 402 (an error status such as 502 or 503, or no answer). It reads vet402's decision for that URL and applies the same rules as for WARN, BLOCK or no record. Up to 0.10.9 it stopped with `no_payment_request` or `seller_unreachable`. A 2xx answer still ends the call, and vet402 that cannot be read still means nothing is paid (`alternatives_unreadable`).

### 0.10.9

- `DecisionResult` and each `alternatives` row carry `inputShapeHash` (a hash of the declared input shape alone). `safePay` already read it at runtime, and now the type names it.

### 0.10.8

- Adds `safePay`, which tries a seller with the same input shape when vet402 stops a payment. See [Pay safely](#pay-safely).
- Adds `wrapFetchWithSafePay`, the delivery check (`judgeDelivery`), the buyer-signed receipt (`signSafePayReceipt`, `verifySafePayReceipt`) and the refund request.
- `pay()`, `payChecked()` and `createVet402Fetch` are unchanged.

### 0.10.7

- `createVouchClient()` takes no argument for key-less use. Before, calling it with nothing threw `Cannot read properties of undefined`.
- The README starts with the key-less seller check (`resolve`, then `getDecision`). The key-only scores follow it.

### 0.10.0

- Adds `createVet402Fetch`, a fetch-shaped wrapper that calls `pay()` for you.
- Adds `Vet402RefusedError`, `Vet402PayFailedError`, and `Vet402AbortError` for failures from that wrapper.
- Adds `MAX_REQUEST_BODY_BYTES` as the size cap when the wrapper reads a request body.
- `pay()` adds `paidResponseTimeoutMs` (default 120 s, `DEFAULT_PAID_RESPONSE_TIMEOUT_MS`) to cap waiting for paid seller headers after payment without cutting the request. Stopping that wait returns `failed` with `signed: true` and a reconciliation `nonce`. Unpaid seller probes close the connection on a header timeout. Vet402 reads and attest POSTs use `requestTimeoutMs` (default 10 s). Integer timeout options must lie between 1 and 2147483647.

### 0.9.0

- `pay` and `payOrRefuse` no longer return `paid` on the seller's word alone. A `PAYMENT-RESPONSE` that says `success: true` but names no transaction, or comes with 202 Accepted or a non-2xx status, now returns `failed` with the reason codes `settle_failed` and `settle_unconfirmed`. The signature and nonce are still returned, so read `receipt` before trying again.

### 0.8.0

- Adds `pay(url, init, { account })`. It reads the seller's 402, checks the URL with vet402 and pays through `payOrRefuse`. Only ALLOW pays by default. WARN needs `allowWarn` and a URL with no record needs `allowUnknown`.
- `pay` never follows a seller redirect.
- `payOrRefuse` is unchanged.

### 0.7.2

- `SpendGuard` counts the day's total in whole micro-dollars (0.000001 USD) instead of adding dollar floats. Before, 99 payments of 0.01 added up to 0.99000000000000007, so a 1.00 `dailyBudgetUsd` refused the 100th payment it should have allowed. The error only ever refused, it never let extra money through. Amounts are rounded up and limits rounded down to the micro-dollar, so a value finer than that can only make the guard refuse sooner. Values within float noise of a whole micro-dollar count as that whole number.

### 0.7.1

- `requireVet402Allow: false` no longer pays when the verdict word is missing or is not `ALLOW`, `WARN`
  or `BLOCK`. The call refuses with `evidence_unavailable` on every path (a `0x` payee, a resource outside
  the catalogue, a Solana payee). In 0.7.0 only the `payeeName` path checked the word, and the other paths
  paid on the caller's floors alone. Callers on the default (`requireVet402Allow` unset or `true`) get the
  same refusals as before.
- `PayOrRefuseResult.receipt` is new (see the section above). It is additive, and no existing field
  changed meaning.
- On Solana, `svmTransaction` is kept when the seller's response cannot be read after the transaction was
  sent. In 0.7.0 it could come back `null` for a transaction that had been sent.
- Requests to vet402's API carry `User-Agent: vet402-sdk/<version>`, so vet402 can count calls per client
  version. It is not set in a browser. Requests to sellers, Solana RPCs and The Graph are unchanged,
  and a seller is not told which SDK is paying.

### 0.7.0: type changes that can break a build

These were not listed when 0.7.0 shipped. They are compile-time changes for TypeScript callers upgrading
from 0.6.0.

- `PayOrRefuseResult` gained two required fields, `rail` and `svmTransaction`. Code that builds a
  `PayOrRefuseResult` by hand (a mock or a test double) must add them.
- `PayRefuseReason` gained members: `insufficient_chain_evidence`, `chain_evidence_unavailable`,
  `insufficient_ens_attestations`, `vet402_unreachable` and the 13 `ens_*` words. An exhaustive `switch`
  over it needs a `default` branch or the new cases.

## Errors

A non-2xx answer throws a `VouchApiError` carrying the API's machine-readable
code and the HTTP status, so you can tell *your key is wrong* from *the service is
having a bad day* without parsing strings:

```typescript
import { VouchApiError } from "@vet402/sdk";

try {
  await vouch.getPayeeScore("0x...");
} catch (err) {
  if (err instanceof VouchApiError && err.status === 401) {
    // err.code === "missing_api_key" | "invalid_api_key" — fix the key.
  }
}
```

## Spend rules

`evaluateSpendRules` answers from the rules you wrote, the one payment, your own
record of payments, and the clock. A rule you leave out is not applied. The day
is the last 24 hours and the hour is the last 60 minutes. A total that lands on
the limit passes. Refusal order: invalid_rules → rules_expired → host_not_allowed →
deny_pay_to → max_per_tx → require_allow → min_delivery_rate →
payee_max_per_day → payee_max_count_per_hour → host_max_per_day →
host_max_count_per_hour → resource_max_per_day → resource_max_count_per_hour →
max_per_day → max_count_per_hour. Host caps use the URL hostname (a non-default
port does not open a separate bucket) and match without case. `perResourceId`
keys match the resource id exactly. Optional `allowHosts` is a list of seller
hostnames (or `*.example.com` wildcards for subdomains only). When the field is
missing, every host is allowed. An empty list allows none. A host that does not
match refuses with `host_not_allowed`.

```ts
evaluateSpendRules({ maxPerTxUsd: 0.1, requireAllow: true, minDeliveryRate: 0.9 }, { payTo: "0x" + "11".repeat(20), host: "api.example.org", resourceId: "r-1", amountUsd: 0.05, recommendation: "ALLOW", deliveryRate: 0.98 }, [], Date.now())
```

Pay only one seller hostname (`~/.vet402/spend-rules.json`):

```json
{
  "version": 1,
  "rules": {
    "maxPerTxUsd": 0.5,
    "maxPerDayUsd": 2,
    "allowHosts": ["api.exa.ai"]
  }
}
```

`payChecked` resolves the URL, reads the payer decision, applies those rules to
the local decision store, and calls `payOrRefuse` only when the rules allow.
`delivered` is true when the seller's paid response is 2xx other than 202 and
the body is not empty.

```ts
await payChecked({ url: "https://api.example.org/v1/quote", rules: { maxPerTxUsd: 0.1, requireAllow: true }, amountUsd: 0.05, account, fetch })
```

`refusedBy` is `store_unreadable` when the store cannot be read or the pending line cannot be written, `payment_pending` when that idempotency key is still pending, `payee_unknown` when neither resolve nor the decision names a payee, or `decision_unavailable` when `requireAllow` is not set and vet402's payer decision could not be read after resolve (the call refuses and does not sign), or `payment_error` when the payment step ended with an error before a signature. When `payOrRefuse` stops the payment, `refusedBy` is its reason, for example `price_above_declared`. When `requireAllow` is set and the decision is unreadable, `refusedBy` is `require_allow`. Spend-rule refusals use the `refusedBy` names from `evaluateSpendRules` (for example `host_max_per_day`, `resource_max_per_day`). A key left pending after a crash stays `payment_pending` and is not paid, so check on chain whether it was paid before calling again with a different idempotency key. One payment reads one decision. `payChecked` hands the one it read to `payOrRefuse`, which reads again only when that one is out of date. `apiKey` is sent on the vet402 reads. The same idempotency key returns the saved result of a signed payment, also after a seller 5xx (with or without a payment-response header), and does not sign again. A call that ended before a signature leaves the key free, so the same key can be used again. `rules.maxPerTxUsd` is also the cap that `payOrRefuse` applies to the payment. Without it that cap is $1. Only records written by `payChecked` count toward the limit, and a payment made by calling `payOrRefuse` directly is not counted.

`exportLocalPurchaseCsv` reads that same decision store and returns CSV text. The header uses the same column names in the same order as `GET /api/v1/observatory/export.csv`. `resource_key` is the request, `tx_hash` is the settlement transaction, and `http_status_paid` is the answer's HTTP status. vet402 does not receive this CSV. vet402 does not label a local row settled, because vet402 has not read the transfer again on chain.

## SpendGuard — pre-payment policy for agents

Buyer-side counterpart to the score lookups above: before your agent *pays*
someone, ask the guard. It returns an allow/deny decision plus
machine-readable reasons — and nothing else. SpendGuard is strictly
non-custodial: it never touches keys, funds, signing, or transaction
submission. Execution stays with your wallet stack (Coinbase AgentKit,
Privy, ...).

> **BREAKING (v0.2.0): fail-closed by default.** Money moves only on a clean
> `ALLOW` verdict unless you explicitly opt out. With no `trustPolicy` set,
> every `evaluate()` performs the payee trust lookup and **denies** when:
>
> | Condition | Reason code |
> |---|---|
> | Recommendation is `WARN` or `BLOCK` | `payee_recommendation_not_allow` |
> | The score came from a degraded read | `payee_score_degraded` |
> | Partial measurement (`signalsUnavailable` non-empty) | `payee_partial_measurement` |
> | The lookup was refused for your key (401/403) | `payee_trust_unauthenticated` |
> | The lookup failed on the service side (5xx, timeout, rate limit) | `payee_trust_unavailable` |
>
> Opt-outs: `trustPolicy: "block-only"` (WARN passes; BLOCK, degraded and
> failed lookups still deny) or `trustPolicy: "custom"` (pre-0.2.0 behaviour —
> only the rules you set apply, and the lookup only runs when
> `minPayeeScore` / `blockOnRecommendation` is set).
>
> **Which default do you have?** Check with `npm ls @vet402/sdk`. **0.1.0**
> has no `trustPolicy` option: the lookup runs only when you set
> `minPayeeScore` / `blockOnRecommendation`, which is what `"custom"` means
> here. **0.2.0 and later** are fail-closed out of the box.

```typescript
const guard = vouch.createSpendGuard({
  maxPerTxUsd: 10,             // deny any single payment above $10
  dailyBudgetUsd: 50,          // deny once today's allowed total would pass $50
  // trustPolicy: "allow-only" is the default: deny anything but a clean ALLOW
  minPayeeScore: 40,           // optional stricter floor on top of the policy
});

const decision = await guard.evaluate({ payee: "0x...", amountUsd: 5 });
if (decision.allow) {
  // hand off to AgentKit / Privy / your own signer
} else {
  console.error(decision.reasons); // e.g. ["payee_recommendation_not_allow"]
}
```

How it works:

- The local rules (`maxPerTxUsd`, `dailyBudgetUsd`) are optional — set only
  the ones you want. Under the default `trustPolicy: "allow-only"` the payee
  trust lookup (`GET /v1/payees/{address}/score`) always runs, but is skipped
  when a local rule already denied, so no quota is burned on a dead payment.
  Only `trustPolicy: "custom"` makes the lookup conditional on
  `minPayeeScore` / `blockOnRecommendation` being set — with `"custom"` and
  neither set, no API calls happen at all.
- Everything the guard cannot vet **fails closed**: a WARN/BLOCK verdict, a
  degraded read, a partial measurement, or a failed lookup all deny (reason
  codes in the table above). A failed lookup names *whose* problem it is:
  `payee_trust_unauthenticated` means the API key is missing or invalid and
  retrying will not help; `payee_trust_unavailable` means the upstream is
  unhappy and retrying might.
- Budget reservation is optimistic: once the local rules pass, the amount is
  reserved *before* the trust lookup awaits and returned automatically if the
  trust rules deny — so concurrent `evaluate` calls within one process cannot
  race past the daily budget together. If an allowed transfer then fails or
  is skipped, call `guard.release(amountUsd)` to give the reservation back.
- The daily budget counter lives **in this process's memory** (UTC day): it
  resets on process restart and is not shared across replicas. Treat it as a
  runaway-agent brake, not an accounting system — persist your own ledger if
  you need durable budgets.

## Mutation check — does the test suite actually guard the rules?

A green suite only proves the tests pass, not that they *hold* the rules.
`test-mutations.mjs` breaks one gate at a time in `src/pay-or-refuse.ts` and
`src/subgraph-evidence.ts` (BLOCK waived, degraded waived, an evidence floor
inverted, `payTo` check removed, the payment module hoisted out of the ALLOW
branch, `_meta.block` faked, key redaction removed, …), rebuilds, runs the
suite, restores the source, and prints one row per mutation:

```
npm run mutations
# | 変異 | 壊した規則 | fail 数 | KILLED/SURVIVED
```

- **KILLED** — the suite went red: that rule is guarded.
- **SURVIVED** — the suite stayed green: that rule is *not* guarded. The run
  exits 1 and the row stays in the table until a test covers it. Do not
  delete a survivor to make the run green.
- The source is always restored (`finally`); every mutation carries a
  `MUTANT` marker, so `grep -rn MUTANT src` must print nothing afterwards,
  and the run ends by re-checking that the tree is green (`restored: green`).

About two minutes for 50 mutations on a laptop (tsc + `node --test` per mutation). `npm run mutations:svm`
runs 21 more against the Solana path.

## Links

Absolute, because relative repo paths do not resolve on the npm package page.

- [API key](https://vet402.com/dashboard/keys) — `VOUCH_API_KEY`
- [API docs](https://vet402.com/docs/api) · [OpenAPI spec](https://github.com/vet402/vet402/blob/main/docs/openapi.yaml)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [Runnable AgentKit SpendGuard demo](https://github.com/vet402/vet402/tree/main/examples/agentkit-spend-guard)
- [x402 integration guide](https://github.com/vet402/vet402/blob/main/docs/x402-integration.md)
- [`@vet402/middleware`](https://www.npmjs.com/package/@vet402/middleware) — seller side (x402 request gate)
- [`@vet402/mcp-server`](https://www.npmjs.com/package/@vet402/mcp-server) — MCP tool

MIT · [vet402](https://vet402.com)


## What the default actually does today (measured 2026-08-25)

**Under the default `trustPolicy: "allow-only"`, SpendGuard currently denies
every payee that exists.** Know this before you wire it into a payment path.
It is not a lookup failure — it is the engine's banding working as designed:

- an unregistered bare wallet is capped at **62** by the wallet engine;
- a payee with no *independent* receiving record is capped at **69**
  (`PAYEE_THIN_SCORE_CEILING`, the 2026-08-13 score-manipulation ruling);
- the ALLOW line is **70**.

On the operator benchmark at <https://vet402.com/accuracy> the 17 known-good
addresses (Vitalik, the Ethereum Foundation, Coinbase, Kraken, the ENS DAO
treasury, Gitcoin) score **0 ALLOW / 17 WARN / 0 BLOCK**, and a live payee
with 48 delivery-verified L1 receipts and zero failures still scores WARN.

**The default is deliberate and is not changing.** "We could not verify this"
must keep meaning "do not pay". The mistake to avoid is reaching for
`trustPolicy: "custom"` to unblock yourself — `"custom"` *also* disables the
staleness (H-2), degraded and partial-measurement refusals, which is almost
certainly not what you wanted.

### `trustPolicy: "evidence"` — accept a WARN you can justify

```typescript
const guard = vouch.createSpendGuard({
  maxPerTxUsd: 10,
  trustPolicy: "evidence",
  requireEvidence: { minL1Deliveries: 3 },
});
```

> **Pick floors that can actually be met.** Measured on production 2026-08-29:
> every payee's `l1DistinctBuyers` is **1** (the observatory is the only buyer
> on record), so a floor of `minL1DistinctBuyers: 2` denies every payee —
> including one with 62 delivery-verified receipts and zero failures. Floors
> are a statement about the evidence that exists, not a wish list.

A WARN passes **only** when the payee's measured `signals.receiving` record
clears the floors you name. Everything else behaves exactly like
`"allow-only"`:

| Situation | `"evidence"` |
|---|---|
| BLOCK | deny (`payee_recommendation_block`) — evidence never overturns a refusal |
| WARN, floors cleared | **allow** |
| WARN, floors not cleared | deny (`payee_insufficient_evidence`) |
| Evidence field absent from the response | counts as **0** — absence is not a pass |
| Degraded read | deny (`payee_score_degraded`) |
| Stale score | deny (`payee_score_stale`) |
| Partial measurement | deny (`payee_partial_measurement`) |
| Lookup failed | deny (`payee_trust_unavailable` / `..._unauthenticated`) |

Floors available: `minL1Deliveries`, `minL1DistinctBuyers`,
`minX402Payments`, `minDistinctPayers`. At least one must be `>= 1` —
all-zero floors would accept every WARN, which is `"block-only"` and has to
be spelled that way. `requireEvidence` is rejected under any other policy, so
the opt-out is always visible at the call site.

> The Python SDK (`vet402`) does **not** yet have `evidence`; its
> `trust_policy` options remain `allow-only` / `block-only` / `custom`.
