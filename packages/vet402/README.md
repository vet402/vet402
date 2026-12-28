# vet402

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

To verify an x402 seller and read its reputation before paying, run `npx vet402 check <url>`: no key, no wallet, nothing is paid.

- **Your code already pays with `@x402/fetch` or `@x402/axios`:** add `vet402BeforeSign` from `vet402/buyer`, which asks vet402 before the wallet signs. Use it with a fetch that does not follow redirects.
- **A coding agent works in your project:** run `npx vet402 init`, which leaves a note after you agree, so that its next conversations check an x402 URL before paying.

This one npm package covers buyer checks and seller-side x402 middleware. The buyer side is
[`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk) and the seller side is
[`@vet402/middleware`](https://www.npmjs.com/package/@vet402/middleware), under one name.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

```bash
npm install vet402@0.1.13
```

Setup guide for each stack: [vet402.com/connect](https://vet402.com/connect).
A free API key: [vet402.com/signup](https://vet402.com/signup). `check` works without one
(60 requests/min per IP, and the first 100 decision and seller-check calls per IP each UTC day are free).

## From the terminal

```bash
npx vet402 check https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search
```

Prints `ALLOW`, `WARN`, `BLOCK` or `UNKNOWN` with the reasons and the public record. Exit code 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error. `--json` prints the full result. No key, no wallet, nothing is paid.

## Leave a note for your AI agent

```bash
npx vet402 init
```

`init` adds a note of six lines to the instruction files of the current project: which command to run before paying an x402 URL, how to read the answer, and how to remove the note.

It shows the full change first and writes after you answer `y`. When no terminal is attached, as when an agent runs it, it prints the change, writes nothing and exits with code 2. The agent shows you the change, and runs `npx vet402 init --yes` once you agree.

- **Files:** `AGENTS.md`, `CLAUDE.md` (or `.claude/CLAUDE.md`), `GEMINI.md` and `.github/copilot-instructions.md` where they exist, and `.cursor/rules/vet402.mdc` in a project with Cursor rules and no `AGENTS.md`. With none of these it proposes a new `AGENTS.md`. `--file <path>` names one file inside the project.
- **What it touches:** the lines between `<!-- vet402:start -->` and `<!-- vet402:end -->`. Your own text between the markers is replaced or removed. The rest of the file keeps its bytes. A second run adds nothing, and a later version updates the note in place.
- **Remove it:** `npx vet402 init --remove`. A file that `init` made is deleted when nothing else is in it. A file that was there before stays, also when it was empty.
- **Other flags:** `--dry-run` shows the change. `--mcp` prints a sample of the MCP settings and writes no settings file.
- **Limits:** a file is replaced in one step, so extended attributes (`xattr`) are not kept. An `init` that is killed half way leaves the old file, and can leave a `.vet402-*.tmp` file next to it that you can delete.
- **Network:** `init` makes no request. An agent that follows the note sends the URL it is about to pay to vet402.com.

Exit code 0 written, nothing to change or `--dry-run`, 2 not written because nobody agreed, 3 refused, usage or file error. It refuses a file that leads outside the project, a link to a file that is not for agent instructions (the target of an accepted link is shown), a file without write permission and broken markers.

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
import { check } from "vet402";
import { payOrRefuse } from "vet402/buyer";
import { privateKeyToAccount } from "viem/accounts";

const resource = "https://api.example.com/v1/quote"; // the x402 URL to pay
const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as `0x${string}`);

const record = await check(resource);
if (record.recommendation !== "ALLOW" || !record.verifiedTerms) throw new Error("vet402 does not say ALLOW");

const r = await payOrRefuse({
  payee: record.verifiedTerms.pay_to, // the wallet vet402 paid and got content from
  resource,
  amountUsd: 0.05, // the most this may cost, in real USDC on Base
  fetch,
  account,
});
if (r.status === "paid") console.log((await r.response?.text()) || "The money moved and the answer is empty.");
else console.log(r.status, r.paymentState, r.decision.reason_codes);
```

This pays real USDC on Base from the wallet in `BUYER_PRIVATE_KEY`, and needs `npm install vet402@0.1.13 viem`. Versions before 0.1.12 pay without returning the answer. For a POST seller, add
`method: "POST"`, `headers` and `body`. `"refused"` stops before a signature. `"failed"` means a payment was signed and no
confirmed answer came back. `r.paymentState` then says whether the money moved: `"paid"`, `"may_have_paid"` or `"not_paid"`.
The same request is not signed again until that is known.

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
