# @vet402/mcp-server

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from vet402's own paid purchases.

To verify an x402 seller and read its reputation before paying, call `check_x402_seller` on the hosted server or `check_resource_decision` on the local one.

MCP tools for Claude Desktop, Cursor, or any MCP client. Published on npm. Use the hosted server at https://vet402.com/mcp or launch locally with npx.

## Which tool answers which question?

### Is this x402 API safe to pay?

Call `check_resource_decision` with the https URL that returns 402. The tool resolves it and returns ALLOW_PAY or REFUSE before any signer loads.

```json
{
  "name": "check_resource_decision",
  "arguments": {
    "url": "https://api.exa.ai/search",
    "method": "POST"
  }
}
```

### How do I cap what Claude or Cursor can spend on x402 APIs?

Call `wallet_status` to read the address, USDC balance, spending limits, and what is left in the last 24 hours for the wallet this server pays with.

```json
{
  "name": "wallet_status",
  "arguments": {}
}
```

No wallet yet? Run `cd ~ && npx -y vet402@latest setup` in a terminal. It asks before it writes anything. It writes the limits to `~/.vet402/spend-rules.json`: `$0.50` per payment and `$2.00` per 24 hours. Other limits: `cd ~ && npx -y vet402@latest setup --per-payment 0.20 --per-day 1`. The limits apply to the vet402 payment tools. Another program running as you can still read the key, so keep only a small amount in this wallet.

### How do I find an x402 API that has delivered?

Call `find_and_pay` in `quote` mode with a plain-word job. It lists sellers from vet402 find and signs nothing.

```json
{
  "name": "find_and_pay",
  "arguments": {
    "q": "weather",
    "mode": "quote"
  }
}
```

### I paid and got nothing back. What happened?

Do not pay again yet. Read `payment_state` on the result of the tool that paid: `paid`, `may_have_paid` or `not_paid`. With `may_have_paid` the first payment can still go through.

With the transaction hash, call `check_after_payment` on the hosted server at https://vet402.com/mcp. It reads the chain, compares the payee with the seller's record, and returns the next step. It signs nothing.

### Is my own x402 endpoint set up correctly?

Call `diagnose_x402_url` for one unpaid 402 read (no key, no wallet).

```json
{
  "name": "diagnose_x402_url",
  "arguments": {
    "url": "https://specfleet.kopachelli.workers.dev/propublica-nonprofits/v1/search",
    "method": "GET"
  }
}
```

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

```bash
npm install -g @vet402/mcp-server   # optional — the configs below use npx
```

## Hosted endpoint (no install)

Since 2026-10-28 vet402 also runs an MCP server on the web at
**`https://vet402.com/mcp`** (Streamable HTTP, stateless, no
key). The server holds no key and signs nothing. `request_payment_approval` opens a page where a person can sign one payment. Without an API key, the first 100 calls per IP each UTC day are free, counted together across `/api/v1/check` (and the /check page), `/api/v1/decision`, `/api/v1/resources/{id}/decision` and the hosted MCP tools except `check_x402_seller`. `/api/v1/check/presign`, `/api/v1/resolve` and `check_x402_seller` are not counted. Past that a counted hosted tool answers isError with `keyless_daily_limit` and
`get_key_url`, and a call with a valid API key is not counted. Full setup, tools, the delivery feed, and limits:
**[https://vet402.com/docs/mcp](https://vet402.com/docs/mcp)**.

```json
{ "mcpServers": { "vet402": { "type": "http", "url": "https://vet402.com/mcp" } } }
```

In Claude Code, add it as an HTTP transport server named `vet402` with that URL.

The hosted endpoint has its own read-only tools. `check_x402_seller` and
`check_my_x402_endpoint` carry the transactions of vet402's own purchases
(`l1_purchases[]`), `record_url` and `method_url`; `find_x402_sellers` carries
`record_url` per row:

| Hosted tool | What it returns |
|---|---|
| `check_x402_seller` | What vet402 saw when it paid an x402 URL (paid attempts, deliveries, the five latest purchases with their transactions), `recommendation`, `reason_codes` and `verified_terms` (the payTo, amount and network of the last delivered purchase; the amount is in 6-decimal ledger units, so multiply it by 10^12 on BNB Chain and by 10 on Stellar before comparing it with a 402) |
| `check_my_x402_endpoint` | For sellers: the catalogs a host is listed in, what happened when vet402 paid its listings, the failure modes with links to the fix-first page, and when vet402 can buy each listing again |
| `find_x402_sellers` | Listings that match `query` with at least one vet402 paid test in the last 30 days and a delivered rate of at least 80%, in the same Wilson order as `GET /api/v1/find` |
| `check_payment_proof` | Reads a PAYMENT-RESPONSE header or a network and a transaction on the chains vet402 reads again after a purchase, and returns found, from, to, asset and amount in atomic units |
| `check_8004_agent` | Same JSON as `GET /api/v1/erc8004/check`: re-read one ERC-8004 Reputation Registry feedback and its proofOfPayment |
| `check_concordium_agent` | One Concordium testnet CIS-8004 agent: the badge status from the agent registry and vet402's verdict (go, no or unproven) from its payments to that agent, with the transaction behind it |
| `check_nearai_attestation` | Latest NEAR AI Cloud TEE snapshot after vet402 re-runs NEAR AI Inference SDK verification (pin 085a304): Gateway keyless ECDSA, Intel PCS TDX, NRAS JWKS for attested vllm models; or `no_run_yet` before the first daily 09:00 UTC run. Read-only, no API key |
| `get_purchase_receipts` | Ed25519 signed purchase_receipt.v1 receipts of vet402's own paid purchases, by x402 URL or purchase_id, with the daily ledger root line of each receipt. Read-only, no API key |
| `check_after_payment` | Same reconciliation as `POST /api/v1/after-pay`: re-read the chain for a settlement transaction and return what moved. Read-only, no API key |
| `check_github_repo` | For sellers: the seller code rules run over one public GitHub repository (file, line, what happens, fix), the x402 package versions in its lockfiles compared with the advisories published on OSV, and how many files were read and skipped. The code is read as text and is not run |
| `safe_pay_plan` | The plan `safe_pay` would follow for one x402 URL, without a key: vet402's verdict, the payee and price vet402 last saw delivered, the alternatives with whether their input shape equals this listing's, and the USD cap. Your own wallet signs. Read-only, no API key |

The hosted endpoint does not pay and holds no signer. `pay_if_trusted` and `safe_pay` stay
in this stdio package only. Payments you approve in the browser are signed by you. They do not count toward the daily limit for unattended payments.
Limits: 120 requests per minute per IP, plus 30 per
minute for `find_x402_sellers` and 30 per minute for `check_my_x402_endpoint`.
`check_payment_proof` shares 20 requests a minute per IP with `POST /api/v1/payment-proof`. `check_8004_agent` shares 30 requests a minute per IP with `GET /api/v1/erc8004/check`. `check_github_repo` takes 6 requests a minute per IP. The OpenAPI spec documents the hosted server as `/api/mcp`.

## Tools

Twelve tools. `check_resource_decision`, `pay_if_trusted`, `safe_pay`, `find_and_pay`, `diagnose_x402_url`,
`wallet_status`, and `audit_seller_code` work with no API key. The `/decision` route answers key-less at 60 requests a minute per IP.
Their `/decision` calls count toward the same 100 free calls per IP each UTC day (`/resolve` is not counted); set `VOUCH_API_KEY` to leave that daily limit.
`diagnose_x402_url` reads one unpaid 402 and does not pay. `audit_seller_code` scans seller source on this machine only and never uploads it to vet402.com. The
other five (`check_agent_trust`, `check_wallet_trust`, `check_payee_trust`,
`explain_trust_score`, `attest_x402_payment`) need `VOUCH_API_KEY`. Without one
the API answers `missing_api_key`.

| Tool | Description |
|---|---|
| `check_agent_trust` | Score by agent ID (optional wallet verification) |
| `check_wallet_trust` | Score by wallet (x402 payer path) |
| `check_payee_trust` | Buyer-side: score a payment *recipient* before paying it (score + dataDepth + recommendation + `degraded` / `signalsUnavailable`) |
| `explain_trust_score` | Human-readable score breakdown (includes x402 + dataCoverage) |
| `attest_x402_payment` | Write settlement attestation after payment verification |
| `pay_if_trusted` | The same gate as `check_resource_decision`, but it **holds the signer**. On anything other than `ALLOW` the payment module is never loaded, so **no signature can exist**. Refusals are machine-readable and happen *before* a signature. Delegates the payment itself to `payOrRefuse` in `@vet402/sdk`. Signing requires `VOUCH_PAYER_PRIVATE_KEY` and `viem` (see "Setup for paying"). Without them the gate still runs and refuses with `payer_not_configured`. Settlement is reported as `settle_claimed`. Only an on-chain re-read may write `settled`. Since 2026-09-06 it also takes `policy` (`requireVet402Allow`, `evidence.source` / `minSubgraphReceipts` / `minL1Deliveries`), merged with the server env before `payOrRefuse` (see `VOUCH_ALLOW_WAIVE_VET402` below). `source: "subgraph"` reads The Graph's x402 Base subgraph (key from `GRAPH_API_KEY`) and returns that read on `decision_record.evidence[]`. A seller outside the catalogue (`/decision` 404) is judged too when `resource` is given. The SDK reads the 402's `payTo`, that address's payee score and the caller's floors (`reason_codes` carries `resource_uncatalogued`). Without `resource` a 404 refuses with `evidence_unavailable`. Since 2026-09-15 `payee` may be a base58 Solana address. The same gate runs (BLOCK / WARN / degraded refuse before the signer. `payTo` must equal `payee` exactly. The 402 must offer Solana USDC over x402 v2 with a facilitator `extra.feePayer`). On `ALLOW` the SDK builds the SVM `exact` transaction and signs it with `VOUCH_SOLANA_PAYER_SECRET_KEY`. A Solana seller outside the catalogue refuses with `resource_uncatalogued` / `evidence_unavailable`. `attested` is always `false` on Solana. With `resource`, vet402 canonicalizes the URL (`/api/v1/resolve?q=<url>&method=<method>`) and the decision and the payment use that listing's own `resource_id`. Another spelling (trailing slash, upper-case host, `:443`, query order) cannot turn a listed BLOCKed resource into an uncatalogued one. A URL that matches no listing on a host vet402 has listings for refuses with `resource_unresolved_host_known`. A `resourceId` that names a different listing refuses with `resource_id_mismatch`. A `/decision` 404 goes to the uncatalogued path only when it says `host_known: false`. |
| `safe_pay` | **0.3.5 (2026-12-07).** Calls `safePay` from `@vet402/sdk` 0.10.9 or later with the wallet in this server's own env (`VOUCH_PAYER_PRIVATE_KEY` and `viem`). vet402 checks the URL first. ALLOW pays it. WARN, BLOCK or no record tries vet402's alternatives for the same use, and pays one automatically only when its `inputShapeHash` equals the checked listing's. At most one payment succeeds, and `spent_usd` never exceeds `max_usd`. Returns `status`, `attempts`, the unpaid `alternatives`, `delivery`, an EIP-712 `receipt` signed by your wallet, a `refund_request` text when a signed payment did not deliver, `payment_state`, and the answer in `response` (see "What a paid call returns"). `maxUsd` is capped by `VOUCH_MAX_PER_TX_USD` and `VOUCH_SESSION_MAX_USD`. Without a payer it refuses with `payer_not_configured` before reading anything. The key never leaves this machine |
| `find_and_pay` | **0.4.x (2026-12-25).** Lists sellers with vet402 find from plain words (`q`) or a starting https URL. Default `mode` is `quote` (zero signatures). Pass `mode=buy` for at most one signature per call and include `quote_id` from a prior quote. The same job is bought a second time only with a new `quote_id`, and only after the first payment went through or the chain shows that it expired unused. When an earlier payment stops a buy, `payment_state` and `summary` describe that payment and `previous_payment` holds its record. Saved quotes live under `~/.vet402/spend/quotes/`. Buy requires a working spend ledger on this server. `max_usd` is capped like `safe_pay` and counts toward the same session total. POST sellers are out of scope: hold the URL and use `safe_pay` |
| `check_resource_decision` | Pre-payment decision for one x402 *resource* (`resourceId` = sha256 hex from `/api/v1/resolve?q=<url>`). It also takes `url` (the URL that answers 402) and resolves it through `/api/v1/resolve`. A URL or id that is not in vet402's catalog comes back as `decision: REFUSE`, `not_in_catalog: true`, `refuse_reasons: ["resource_uncatalogued"]` with up to 5 catalogued endpoints on the same host. Pass `method` as GET or POST. The default is GET. Pass `network` (CAIP-2, or a name such as `base` or `solana`) to read the listing on the chain you will pay on. Without it vet402 reads the Base listing first. `decision_network` repeats it. Returns `decision` (`ALLOW_PAY` \| `REFUSE`), `safe_to_pay`, `refuse_reasons`, and the full `measurement` body (L0 to L2 facts, `reason_codes`, `freshness`, `evidence`, `rules_version`). `role=payee` + `payer` asks the seller-side question instead. It also takes your own policy (`amountUsd`, `maxPerTxUsd` default 1, `minL1Deliveries`, `requireVet402Allow` default true) and returns `measurement.caller_policy` in the SDK's words. The `maxPerTxUsd` you pass is capped by `VOUCH_MAX_PER_TX_USD` (default 1) |
| `diagnose_x402_url` | Read one unpaid 402 for an https URL before anyone pays. No key and no wallet. Pass `method` as GET or POST (default GET). vet402 fetches once and returns ALLOW, WARN, or BLOCK, the cheapest payable accept, and one fix line per check. This tool does not pay and does not sign. |
| `wallet_status` | Read the wallet this server pays with. Returns the Base address, the USDC balance, the spending limits, the amount used in the last 24 hours, what can be spent now, and payments that are not confirmed yet. A value that could not be read is `null` with a code in `problems`, never 0. When the server cannot pay, `payer_ready` is `false`, and `reason` and `how_to_fix` say why and what to do. It signs nothing and changes no file. The balance is read from the RPC in `VET402_PAYMENT_RPC_URL`, or a public one, so the operator of that RPC sees the address |
| `audit_seller_code` | Static audit of seller x402 integration source on this machine. Pass `path` (directory root), best as an absolute path. A relative `path` starts at the folder in `VET402_START_DIR`. When that is not set, it starts at the folder the server runs in, which is your home folder with `cd ~`. Reads files under `path` only. Optional `live_url` adds the unpaid `npx vet402 lint` probe against that URL. Returns JSON with `findings` and `exit_code` 1 when any high-severity static finding is present. Not on the hosted stream at vet402.com/mcp |

When spend rules are not active and the spend ledger file cannot be used, `pay_if_trusted` still signs. The response adds `spend_ledger_unreadable`, `spend_ledger_unwritable`, or `spend_ledger_busy` to `decision.reason_codes`. When spend rules are active, the same failure stops the payment before a signature. If the ledger shows that spend rules were used, the payment stops. `find_and_pay` with `mode` `buy` still requires a working spend ledger.

### Reading a `check_payee_trust` result

The tool returns the API body verbatim. Two of its fields **override
`recommendation`**, and the tool description tells the model so:

- `degraded: true` — an input could not be read at all; the body is a refusal,
  not a measurement.
- `signalsUnavailable` non-empty — some inputs were not measured
  (`wallet_metrics`, `native_drain`, `usdc_drain`, `outcome_history`); the view
  is partial.

Either one means the payee was not fully checked, and an unchecked payee is not
a safe one. The same goes for a tool error, including `lookup_timeout`: no
answer is not an ALLOW.

## Setup — Claude Desktop

A key is optional. Without `VOUCH_API_KEY`, `check_resource_decision`, `pay_if_trusted`, `safe_pay`, and `diagnose_x402_url` still run. The
five score and attest tools answer `missing_api_key`. To use every tool that needs a key, get one at
[vet402.com/dashboard/keys](https://vet402.com/dashboard/keys). Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`
(`%APPDATA%\Claude\claude_desktop_config.json` on Windows) and restart the app:

```json
{
  "mcpServers": {
    "vouch": {
      "command": "/bin/sh",
      "args": ["-c", "export VET402_START_DIR=\"$PWD\" && cd ~ && exec npx -y -p @vet402/mcp-server@0.6.0 vet402-mcp"],
      "env": {
        "VOUCH_API_URL": "https://vet402.com/api/v1",
        "VOUCH_API_KEY": "vouch_live_your_key_here"
      }
    }
  }
}
```

## Setup for paying

From 0.6.0 the server comes with `viem`, the library that signs. Keep `command` and `args` as above and add `VOUCH_PAYER_PRIVATE_KEY` to `env`. On macOS and Linux keep the `cd ~` part: it starts the server in your home folder. On Windows, run `npm install -g @vet402/mcp-server@0.6.0` and use `"command": "vet402-mcp"` without `args`.

The version is named because the payment behavior differs by version. 0.5.0 waits until the tool result has been sent before it marks the answer as delivered, and does not sign the same request again until then. With `allow_repeat_payment: true` it still signs again on purpose, once the earlier payment finished or can no longer settle. Versions before 0.4.0 pay without returning the whole answer.

Instead of the key itself, `env` can name a wallet file. Set `VET402_WALLET_FILE` to the full path of a file that holds the key as one line, `0x` and 64 hex digits. The file must be a regular file of your user with the permissions 600 or 400. Name the limits file and the spend folder in the same block with `VET402_SPEND_RULES` and `VET402_SPEND_DIR`. A limits file that is named there and goes missing stops every payment.

This is a small spending wallet, like cash in a pocket. The limits apply to payments made through vet402 tools. They do not stop a program that reads the key file. The most you can lose is what is in the wallet. Suggested balance: up to 5 USDC.

For a Solana payee, write `-p @solana/web3.js` before `-p @vet402/mcp-server@0.6.0` in `args`. With a global install, run `npm install -g @vet402/mcp-server@0.6.0 @solana/web3.js`.

## Setup — Cursor

Same block in `~/.cursor/mcp.json` (or a project-local `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "vouch": {
      "command": "/bin/sh",
      "args": ["-c", "export VET402_START_DIR=\"$PWD\" && cd ~ && exec npx -y -p @vet402/mcp-server@0.6.0 vet402-mcp"],
      "env": {
        "VOUCH_API_URL": "https://vet402.com/api/v1",
        "VOUCH_API_KEY": "vouch_live_your_key_here"
      }
    }
  }
}
```

Confirm it starts before wiring it into a client:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' \
  | (cd ~ && npx -y @vet402/mcp-server)
```

A `serverInfo` line comes back on stdout. The package also installs a
`vet402-mcp` binary, if you prefer `cd ~ && npx -p @vet402/mcp-server vet402-mcp`.

## Environment

| Variable | Default | Description |
|---|---|---|
| `VET402_API_KEY` | — | API key for vet402 (preferred name). When set, it overrides `VOUCH_API_KEY` for the same value. |
| `VOUCH_API_KEY` | — | Older name for the same key. Optional since 2026-09-07: `check_resource_decision` and `pay_if_trusted` read `/decision` key-less (60/min per IP, then 429 `rate_limited`). When the free calls of the day are used up, the tools refuse with `keyless_daily_limit` and sign nothing. Set a key, or call again after 00:00 UTC. The score and attest tools still need one (the API answers `missing_api_key`). [Create one here](https://vet402.com/dashboard/keys). |
| `VOUCH_API_URL` | `https://vet402.com/api/v1` | API base URL. Override only to point at another deployment. |
| `VET402_WALLET_FILE` | — | Full path of the wallet file that pays on Base, in place of `VOUCH_PAYER_PRIVATE_KEY`. A file that is missing, open to others, a link, or broken is refused with `wallet_file_missing`, `wallet_file_unsafe` or `wallet_file_invalid`, and with `wallet_address_mismatch` when the `wallet.json` next to it names another address. If `VOUCH_PAYER_PRIVATE_KEY` is also set and does not name the same wallet, the tools refuse with `payer_conflict`. Nothing is signed in these cases. A wallet file that this variable does not name is not used. |
| `VOUCH_SOLANA_PAYER_SECRET_KEY` | — | Solana payer for `pay_if_trusted` when `payee` is a base58 address (2026-09-15). `solana-keygen` JSON array or base64 of the 64-byte secret key. Needs `SOLANA_RPC_URL` and `@solana/web3.js` installed next to the server; without them a base58 payee refuses with `payer_not_configured`. The Base payer (`VOUCH_PAYER_PRIVATE_KEY`) is never used for a Solana payee, or the reverse. Never commit or print a real value. |
| `SOLANA_RPC_URL` | — | Solana RPC the payer reads one `getLatestBlockhash` from, only after an `ALLOW` (2026-09-15). An earlier Solana payment whose result was unclear is also looked up here. Use an RPC with full history: one that no longer holds the block of that payment leaves it at `may_have_paid`. |
| `GRAPH_API_KEY` | — | Graph Gateway key for `pay_if_trusted` when `policy.evidence.source` is `"subgraph"` or `"both"`. Read from env only — never from tool input, so it never enters the model's context. Without it such a call refuses with `graph_key_not_configured` before reading anything (2026-09-06). |
| `VOUCH_TIMEOUT_MS` | `10000` | Per-request timeout. Cannot be disabled — a lookup that never returns cannot be failed closed on. A malformed value falls back to the default rather than breaking every tool call. |
| `VOUCH_SESSION_MAX_USD` | `10` (10× default per-tx ceiling) | One cumulative USD cap for `pay_if_trusted`, `safe_pay` and `find_and_pay` together in this process. Reservations are taken before signing; unsigned refusals release the reservation; successful signatures always count even when the cap is exceeded. |
| `VOUCH_ALLOW_WAIVE_VET402` | unset | When `true`, the server may waive vet402 `WARN` only if env/tool floors are met. Tool input cannot waive on its own — it may only require stricter `requireVet402Allow: true` or raise floors. Floors use the **maximum** of env and tool values; evidence `source` takes the strictest side: the same source stays, a different one becomes `both` (read both, refuse if either cannot be read; without `GRAPH_API_KEY` that refuses with `graph_key_not_configured`). |
| `VOUCH_MIN_L1_DELIVERIES` | — | With `VOUCH_ALLOW_WAIVE_VET402=true`, sets the operator's minimum delivered L1 purchases floor (integer ≥ 1). Merged with any higher floor from tool `policy.evidence`. |
| `VET402_PAYMENT_JOURNAL` | `~/.vet402/payments` | Directory for unresolved payments. `off` keeps them in memory only, and a restart then forgets them unless the spend ledger (`VET402_SPEND_DIR`) is on, because the ledger also holds an unresolved request. When the default directory cannot be written, the server also uses memory only, and says so in its log and in each paid result. A directory named here that cannot be written stops the payment before the wallet signs. |
| `VET402_SPEND_DIR` | `~/.vet402/spend` | Directory for the shared spend ledger used by `pay_if_trusted`, `safe_pay` and `find_and_pay`. Upgrade every server and SDK that uses the same directory together. `off` turns recording off. When spend rules are enabled, `off` also blocks signing. Values like `0`, `false`, or `none` refuse signing. With `off` here and `VET402_SPEND_RULES=off`, this server does not look at the default ledger and still signs. With `off` here, spend rules unset and no default spend-rules file, a healthy default ledger with `"rulesSeen": false` or a missing ledger file allows payment with no extra notice. A default ledger that is corrupt, has another version or a wrong shape, or cannot be read because of file permissions or because its path is a folder does not stop the payment: each such call can sign, and its result names `spend_ledger_unreadable`, unless the ledger can be read and its bytes show rules were used before (`"rulesSeen": true`), in which case this server does not sign. Any other failure to look at that file refuses signing. |
| `VET402_SPEND_RULES` | `~/.vet402/spend-rules.json` when that file exists | Owner spend-rules JSON for 24-hour totals and related caps across both payment tools. Optional `allowHosts` lists seller hostnames that may be paid (for example `["api.exa.ai"]`). Only the word `off` disables rules. Values like `0`, `false`, or `none` refuse signing. After rules were applied once, deleting the default file refuses signing until the owner sets `off`. Tool input cannot change these limits. |
| `VET402_APPROVAL_LINK` | on when spend rules apply | When a spend rule or per-tx ceiling blocks payment, the server may call the public vet402 MCP `request_payment_approval` and return a browser link. Set to `off` to keep the old refusal only. |
| `VET402_APPROVAL_MCP_URL` | `https://vet402.com/mcp` | Streamable HTTP endpoint for approval requests. Tests point this at a local mock. |
| `VET402_BUY_ENTRY` | off | Experimental. Set to `on` to expose the `buy` tool on this stdio server. Default is off; other tools stay the same when it is off. Within 7 days the same `buy` call pays one time. The next one answers `paid` with `spent_usd` 0. After a direct payment it has no content. After a payment through Protect it can bring the content again. To buy the same thing again, send the `payment_info_hash` of the last answer as `buy_again`. |
| `VET402_PAYMENT_RPC_URL` | public RPC of the chain | JSON-RPC read when it is unclear whether a payment went through. |
| `VET402_PAID_CONTENT_DIR` | `vet402-paid-<user id>` in the system's temporary directory | Where answers that do not fit in the result are saved. The default directory is open to your user only, and the server deletes files there after 7 days. The system can clear it earlier. Name another directory for answers you want to keep. The server deletes nothing there. |

`allowHosts: ["api.exa.ai"]` pays only that host. Any other host stops with: Stopped: this seller's host is not in allowHosts in the owner's rules file.

### Browser approval when spend rules block payment (0.4.0)

When `VET402_SPEND_RULES` applies and a payment hits a daily total, hourly count, per-tx cap, or the server per-tx ceiling, the result may include `approval` with `url`, `id`, `expires_at`, and a one-time `retrieval_token`. `pay_if_trusted` stops above the ceiling before it asks the seller for a price. When vet402 allows the seller, it then sends one request without a payment to read that price for the link. A seller that vet402 does not allow gets no link. A refusal for the session cumulative cap alone happens before the x402 offer is read, so no approval link is returned on that path unless the tool already pinned an accept from an earlier step. The server sends only `url`, `method`, `network`, and `max_amount_usd` to vet402. The full URL, including query, is stored at vet402. `retrieval_token` is returned once and is not written to the spend ledger or logs. Open the link in a browser, then call `get_payment_approval` on the public MCP at vet402.com/mcp to receive the payment header. Set `VET402_APPROVAL_LINK=off` to disable this path. Owners place spend rules at the path named by `VET402_SPEND_RULES`.

### What a paid call returns (0.4.0)

`safe_pay` and `pay_if_trusted` return two fields to read first.

- `payment_state` is what happened to the money. `paid` means it moved. `may_have_paid` means it moved or can still move, or that the records of earlier payments could not be read. `not_paid` means it did not move. When the seller sends no usable receipt, the server reads USDC on the payment chain before it answers.
- `response` is what was bought: `status`, `content_type`, `body_preview`, `total_bytes` and `sha256`. Text comes back up to `max_content_chars` (default 20,000, at most 200,000). A longer answer, and anything that is not text, is saved whole to a file only you can read, named in `saved_to`. The content is the seller's and vet402 does not check it.
- When spend rules or the ledger stop payment, the SDK may set `spend_rule`, `spend_rule_cap_usd`, and `spend_ledger_busy_files`. `pay_if_trusted` carries them on `decision_record`. `safe_pay` carries them on the top-level result. Each field is omitted when it does not apply.
- Before the wallet signs, `safe_pay`, `pay_if_trusted` and `find_and_pay` read its USDC balance on the payment chain. When it is below what the payment needs, nothing is signed and the reason is `payer_insufficient_balance`. `balance_shortfall` has the wallet address, the chain, the balance, the amount needed, and `held_usdc`, the part that earlier unfinished payments can still take. Add USDC and make the same call again. There is no waiting time. A balance that cannot be read within 3 seconds does not stop the payment. The result then has `balance_unchecked`.

Both tools take `body` and `headers` for the seller.

An answer is read for up to 120 seconds and 100 MB. When it breaks off or passes a limit, `response.complete` is `false`, the part that came is returned and saved, and the same request is not paid again. An empty answer is reported as empty and is not paid for again unless the call sets `allow_repeat_payment: true`. An error after the wallet signed is reported as `may_have_paid` and counts toward the session cap.

A second call with the same request signs nothing while an earlier payment for it is unresolved, and nothing after a payment that went through without an answer. After an answer arrives, another call for the same URL is treated as a new purchase and can sign again. Whether two calls are the same request is decided from the URL string, HTTP method, and body together: a trailing slash or a different query means a different request. Two MCP servers that share the same spend ledger directory (`VET402_SPEND_DIR`) coordinate through the on-disk ledger lock: the same request started at the same moment still yields at most one signature in total. When no spend rule is active and the ledger is corrupt, has another version or a wrong shape, or cannot be read because of file permissions or because its path is a folder, the payment goes ahead without this coordination and the result says spend_ledger_unreadable, unless the ledger can be read and its bytes show rules were used before (`"rulesSeen": true`), in which case this server does not sign. The payment also goes ahead without this coordination when no spend rule is active and the ledger lock stays held (`spend_ledger_busy`) or the ledger folder cannot be written (`spend_ledger_unwritable`), so a second call with the same request can then sign again. With `VET402_SPEND_RULES=off` and `VET402_SPEND_DIR=off`, this server does not peek at the ledger and those bytes do not block signing. Different machines, different `VET402_SPEND_DIR` values, or `VET402_SPEND_DIR=off` do not share that ledger, so both can still sign. After the first answer arrives, a later call with the same URL string is a new purchase and can sign again, so two fast workers assigned the same URL can both pay if the first answer lands before the second signs. `allow_repeat_payment: true` buys again on purpose once the earlier payment went through, or can no longer go through. While its authorization can still be used, the call signs nothing. This memory lasts 24 hours. Unresolved payments on an EVM chain are also kept in `~/.vet402/payments` (see `VET402_PAYMENT_JOURNAL`), one file each, so it holds after a restart. When this default directory cannot be written, this server uses memory only, and a restart clears it. The files do not hold Solana payments. The spend ledger does, so with `VET402_SPEND_DIR=off` a restart forgets them. The files hold no key and no signature.

### A payment that stays unclear

`may_have_paid` clears by itself once the chain shows what happened to the payment. If it does not, first check that `SOLANA_RPC_URL` (Solana) or `VET402_PAYMENT_RPC_URL` (EVM) answers and keeps full history. A Solana payment can still stay unclear when it is the first transaction of the wallet, or when the wallet made more transactions after it than one lookup reads.

While the spend ledger is on, no tool input clears it, because a model must not decide this. The owner of the wallet can:

1. Stop every server and program that uses the spend folder. Wait until at least 15 minutes have passed since the call that stayed unclear. Until then the payment can still go through.
2. Then open the wallet in a block explorer. Look for any transfer of that amount out of the wallet from the time of the call on. The receiver can be a contract instead of the seller. If the transfer is there, the payment went through. Do not pay again. Ask the seller for the answer.
3. Check every other payment that is still unclear in the same way. A new folder forgets all of them, and also payments that went through without an answer. The same request can then be paid a second time. Do not send a request again when its payment is on the chain.
4. If the transfer is not there, point `VET402_SPEND_DIR` to a new empty folder in every server and program that used the old one. For an EVM payment also point `VET402_PAYMENT_JOURNAL` to a new empty folder. Then start them again. The next call can sign.

The 24-hour and hourly totals of the spend rules start at zero in the new folder, so up to one more full limit can be spent that day. To avoid that, lower the limits in the spend-rules file for the next 24 hours. Saved quotes and open approval requests stay in the old folder and cannot be used. Keep the old folder as the record.

`pay_if_trusted` takes optional `onUnresolved`: `uncatalogued` (default, judge like any seller outside the catalogue) or `refuse` (stop on a shared host when the URL matches no listing).

Requests to the vet402 API carry `User-Agent: vet402-mcp/<version>`, so
vet402 can count calls per client version. Sellers are not sent it.

> **0.1.0 defaults `VOUCH_API_URL` to `http://localhost:3000/api/v1`** — a
> development default that shipped by accident. The configs above set it
> explicitly, so they are correct on every version; 0.1.1 and later default to
> the hosted API.

## Example prompts

- "Check trust for agent 42 on Base"
- "Is wallet 0xabc... safe to accept x402 payment from?"
- "Is it safe to pay wallet 0xdef...? Check its payee trust first"
- "Explain the trust score for agent 7"

## Building from the repo (contributors)

```bash
git clone https://github.com/vet402/vet402.git
cd vet402/packages/mcp-server && npm install && npm run build
# then point your client at "command": "node", "args": ["<abs>/dist/index.js"]
```

## Links

- [MCP setup guide](https://github.com/vet402/vet402/blob/main/docs/mcp-setup.md)
- [API docs](https://vet402.com/docs/api) · [OpenAPI spec](https://github.com/vet402/vet402/blob/main/docs/openapi.yaml)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk) — buyer side (SpendGuard)
- [`@vet402/middleware`](https://www.npmjs.com/package/@vet402/middleware) — seller side (x402 request gate)

MIT · [vet402](https://vet402.com)
