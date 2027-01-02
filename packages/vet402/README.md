# vet402

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

To verify an x402 seller and read its reputation before paying, run `npx vet402 check <url>`: no key, no wallet, nothing is paid.

## Which command do I need?

### Is this x402 API safe to pay?

Run a buyer check on the URL. vet402 reads its own purchase record and prints ALLOW, WARN, BLOCK or UNKNOWN.

```bash
npx vet402 check https://api.exa.ai/search
```

```
ALLOW  https://api.exa.ai/search
  reasons: l0_pass, l1_delivered, l2_conform
  last delivered purchase: pay_to 0x6d6e695b09861467c7d462f5aaf31cf3540b9192 on eip155:8453, 7000 atomic (2026-12-28T15:50:15.413Z)
  record: https://vet402.com/observatory/e/521e929e-5f89-4603-a964-d1812caf118f
```

Captured 2026-12-31 UTC from `npx vet402@0.2.0 check` in an empty folder with a temporary HOME.

### How do I cap what Claude or Cursor can spend on x402 APIs?

`setup` creates a small agent wallet and writes spending limits (`$0.50` per payment and `$2.00` per 24 hours by default) plus the vet402 MCP server entry in the AI apps it finds.

```bash
cd ~ && npx -y vet402@latest setup --dry-run
```

```
vet402 setup

This will:
  1. Create a wallet on this computer: ~/.vet402/wallet
  2. Set spending limits: $0.50 per payment, $2.00 per 24 hours
…
Dry run. Nothing was written.
```

Captured 2026-12-31 UTC. Run it without `--dry-run` to create the wallet. It asks before it writes anything. Add `--per-payment 0.20 --per-day 1` to set your own limits. The limits apply to the vet402 payment tools. Another program running as you can still read the key, so keep a small amount in this wallet.

### How do I find an x402 API that has delivered?

List sellers vet402 paid in the last 30 days with at least one delivery through the public find API (no key, no wallet).

```bash
curl -sLG 'https://vet402.com/api/v1/find' --data-urlencode 'q=weather' -d max_usd=0.05 -d pay_network=base -d limit=3
```

```
{"basis":"q","input":"weather","query_terms":["weather"],"alternatives":[{"url":"https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather",…
  "delivered_rate":"1 of 1",…
```

Captured 2026-12-31 UTC. Pick a row, read its `url` once without paying, then run `npx vet402 check` on that URL.

### I paid and got nothing back. What happened?

Re-read the chain for your transaction hash and compare it with the seller URL. This needs no key and signs nothing.

```bash
curl -sL -X POST https://vet402.com/api/v1/after-pay \
  -H 'content-type: application/json' \
  -d '{"network":"eip155:8453","transaction":"0x97fafc5ea126080a970aeea2c4bbdf658e0d2518cca8e83c23a28e3341f4ce67","url":"https://api.exa.ai/search","method":"POST"}'
```

```
{"summary":{"do":"find_your_hash","money":{"moved":"yes"},…
```

Captured 2026-12-31 UTC with the hash of one of vet402's own purchases, which is why it says `find_your_hash`. Put in your hash, URL and method. Do not pay again before you read `summary`.

### Is my own x402 endpoint set up correctly?

`lint` reads the 402 of your URL once. It pays nothing and publishes nothing.

```bash
npx vet402 lint https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search
```

```
pass  https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search
  reasons: l0_pass
  http: 402
```

Captured 2026-12-31 UTC from `npx vet402@0.2.0 lint`.

- **Your code already pays with `@x402/fetch` or `@x402/axios`:** add `vet402BeforeSign` from `vet402/buyer`, which asks vet402 before the wallet signs. Use it with a fetch that does not follow redirects.
- **You want your AI app to pay x402 sellers from a small wallet with limits:** run `cd ~ && npx -y vet402@latest setup`.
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
npm install vet402@0.2.0
```

Setup guide for each stack: [vet402.com/connect](https://vet402.com/connect).
A free API key: [vet402.com/signup](https://vet402.com/signup). `check` works without one
(60 requests/min per IP, and the first 100 decision and seller-check calls per IP each UTC day are free).

## From the terminal

```bash
npx vet402 check https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search
```

Prints `ALLOW`, `WARN`, `BLOCK` or `UNKNOWN` with the reasons and the public record. Exit code 0 ALLOW, 1 BLOCK, 2 WARN or UNKNOWN, 3 usage or network error. `--json` prints the full result. No key, no wallet, nothing is paid.

## One purchase as one HTML file

Call `safePay` with an `idempotencyKey` and a `paymentJournal` from `createFilePaymentJournal`, and save the `receipt` of the result as JSON. A payment made without an `idempotencyKey` is removed from the journal when it is delivered, so `record` cannot find it. `record` reads both, compares the payment, the answer and any refund, and writes one self-contained HTML file. Nothing is paid and no key is read.

```bash
npx vet402 record ./receipt.json --journal ./payments --rpc https://your-base-rpc.example --out purchase.html
```

The chain is read through the RPC you pass, so you choose who sees which purchase you look up. Without `--rpc` the page says that the payment was not looked up on the chain, and the exit code is 2. Without `--out` the file is named after the transaction. A file that is already there is left as it is. `--json` prints the result, and writes the HTML file when `--out` is given.

Exit code 0 when the records prove a payment, 1 when they do not agree with each other, 2 when a payment or its answer is not proven, 3 on a usage, file or read error.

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

## Set up a wallet for your AI apps

```bash
cd ~ && npx -y vet402@latest setup
```

Keep the `cd ~` part. npx reads settings and programs from the folder it runs in, and a project you downloaded can bring its own.

`setup` creates a small wallet on this computer, sets spending limits, and adds the MCP server `vet402-wallet` to the AI apps it finds. It shows the plan, asks once, and then starts the server to check that it can read the wallet. Nothing is signed or paid.

This is a small spending wallet, like cash in a pocket. The limits apply to payments made through vet402 tools. They do not stop a program that reads the key file. The most you can lose is what is in the wallet. Suggested balance: up to 5 USDC.

This wallet holds USDC on Base and pays sellers that accept it. Send USDC on the Base network and on no other. Start with 1 USDC, check that it arrives, and keep up to 5 USDC. No ETH is needed to pay: the wallet signs, and the seller's side sends the transaction.

- **Systems:** macOS and Linux, WSL included. Inside WSL it reaches the apps in WSL, and an app on the Windows side stays as it is. Native Windows is not supported yet.
- **Key:** it stays in `~/.vet402/wallet`, in files with access for your user alone. vet402 does not receive it and cannot recover it. Programs that run as your user, including AI agents, can read it.
- **Limits:** $0.50 per payment and $2.00 per 24 hours, counted from the time of each payment. `--per-payment` takes up to 1 and `--per-day` up to 10. An amount above the first limits needs a person who answers the question in a terminal. The limits are in `~/.vet402/spend-rules.json`, and a second `setup` does not change them. If the limits file is deleted, setup writes the first limits again. The 24-hour total uses this computer's clock.
- **Allowed sellers:** the first `setup` can repeat `--allow-host <hostname>` (or `*.example.com`) to write `allowHosts` into the new limits file. A bad hostname is rejected and nothing is written for that flag. If the limits file already exists, `allowHosts` is not changed: setup prints the line to add by hand and exits with a non-zero status. Example for one seller: `cd ~ && npx -y vet402@latest setup --allow-host api.exa.ai`.
- **Approval links:** `--no-approval-link` sets `VET402_APPROVAL_LINK=off` on the registered MCP server so spend-limit refusals do not return a browser approval link.
- **Not enough USDC:** a purchase that costs more than the wallet holds is not signed. The answer names the balance, the amount needed and the address to fund. After that the same purchase goes through without a wait.
- **Above a limit:** a payment link for approval can be offered, up to $5. That payment comes from another wallet and is not counted in these limits.
- **Network:** `setup` downloads the server from npm, starts it once and reads the balance from a public Base RPC.
- **Without a terminal,** as when an agent runs it: the plan is printed, nothing is written and the exit code is 2. The agent shows you the plan, and runs `cd ~ && npx -y vet402@latest setup --yes` once you agree. `--dry-run` prints the plan as well.
- **Running it again** keeps the wallet, the limits and your other settings. A run that was cut off goes on from there.

| App | How `setup` adds the server |
|---|---|
| Claude Code | through the `claude` command, for your user, in any project |
| Codex | through the `codex` command |
| Cursor | one entry in `~/.cursor/mcp.json` |
| Claude Desktop | macOS: one entry in `~/Library/Application Support/Claude/claude_desktop_config.json`. Linux: in `~/.config/Claude/claude_desktop_config.json` |
| VS Code | `--app vscode` prints the text to paste |

`--app <name>` picks the apps: `claude-code`, `codex`, `cursor`, `claude-desktop`, `vscode`. A copy of the old settings goes to `~/.vet402/backup` first. Those copies can hold keys that were in your settings. To delete them, run `rm -r ~/.vet402/backup`. After that, `--remove` takes out the entry and does not bring back the old bytes. A settings file that is a link, has no write permission or has comments is left as it is, and the text to paste is printed. The entry holds the places of the files and the fixed version of the server. It holds no key.

When an app already has a wallet key in its settings (`VOUCH_PAYER_PRIVATE_KEY`), `setup` names the app, changes nothing and exits with 3. Save a copy of that key before you remove it from the settings. If you delete the key without a copy, the money in that wallet is lost. No wallet is created and no limits are set. When an app has a server under another name that uses this wallet, `setup` says so and adds nothing there.

`cd ~ && npx -y vet402@latest setup --remove` takes the entry out of the apps. A settings file that nobody changed since `setup` gets its old bytes back, and one that `setup` made is deleted. An entry that you changed by hand stays. The wallet is not deleted.

Exit code 0 done, nothing to change or `--dry-run`, 2 not written because nobody agreed, 3 refused, usage error or not finished. 3 also means that no app can use the wallet yet, or that an app already has a wallet key in its settings.

## Balance and recovery

```bash
cd ~ && npx -y vet402@latest wallet
```

Shows the address, the balance on Base, the limits, what was used in the last 24 hours, what can be spent now, payments that are not confirmed yet, and how to take money out. `--json` prints the same as JSON. When the balance cannot be read, it says so and shows no number. An unconfirmed payment may be paid or returned, so it is shown apart from what was used. Exit code 0 read, 2 a part could not be read, 3 no wallet, usage or file error.

The balance comes from a public Base RPC. Its operator can see your address and IP address. `VET402_PAYMENT_RPC_URL` names another one.

- `cd ~ && npx -y vet402@latest wallet backup` shows the recovery words in a terminal used by a person, and refuses anywhere else. Use a window that no AI agent can read, and write the words on paper.
- `cd ~ && npx -y vet402@latest wallet restore` puts the wallet on another computer from the 12 or 24 words, or from a key that starts with `0x`. What you type is not shown, and words are not taken as arguments. A different wallet that is already there stays as it is. The 24-hour total starts again there.

To take money out, enter the recovery words in a wallet app that supports Base and send the USDC from there. To see the words, run `cd ~ && npx -y vet402@latest wallet backup`. That app needs a little ETH on Base for the network fee. vet402 has no command that sends money out. From then on that app holds the key of this wallet too, so anyone who can use the app can spend from it.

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

This pays real USDC on Base from the wallet in `BUYER_PRIVATE_KEY`, and needs `npm install vet402@0.2.0 viem`. Versions before 0.1.12 pay without returning the answer. For a POST seller, add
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
