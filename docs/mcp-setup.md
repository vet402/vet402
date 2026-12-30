# MCP Setup Guide

Connect vet402 trust tools to Claude Desktop, Cursor, or any MCP client.

The server is published as [`@vet402/mcp-server`](https://www.npmjs.com/package/@vet402/mcp-server).
There is nothing to clone or build — your MCP client launches it with `npx` from your home folder.

## Let your AI app pay, in one line

```bash
cd ~ && npx -y vet402@latest setup
```

This makes a small wallet with limits ($0.50 per payment, $2 per 24 hours) and adds the server to Claude Code, Codex, Cursor or Claude Desktop, on macOS and Linux. Guide: [vet402.com/docs/wallet](https://vet402.com/docs/wallet). The rest of this page is the setup by hand.

## Tools

| Tool | What it answers |
|---|---|
| `check_agent_trust` | Score by ERC-8004 agent ID (optional wallet verification) |
| `check_wallet_trust` | Score by wallet (x402 payer path) |
| `check_payee_trust` | Buyer side: score a payment *recipient* before paying it |
| `explain_trust_score` | Human-readable score breakdown |
| `attest_x402_payment` | Write a settlement attestation after payment verification |
| `pay_if_trusted` | Pay an x402 resource **only if** the decision is `ALLOW` — the signer is unreachable on any other outcome (2026-09-05). `payment_state` and `response` say what happened to the money and what was bought (0.3.7). Paying needs a wallet in this server's env, see the [package README](../packages/mcp-server/README.md#setup-for-paying) |
| `safe_pay` | Pay an x402 URL through `safePay` from `@vet402/sdk` with the wallet in this server's env. A WARN, BLOCK or unknown seller is replaced by an alternative only when its input shape matches. At most one payment succeeds and the total stays under `maxUsd` (0.3.5, 2026-12-06). `payment_state` says what happened to the money and `response` carries what was bought (0.3.7) |
| `find_and_pay` | List sellers with vet402 find from `q` or a starting https URL, then quote without signing or buy with at most one signature. Saved quotes live under `~/.vet402/spend/quotes/` when the spend directory is available; otherwise quote returns a probe only with no `quote_id`. Buy needs the spend ledger. Shares the session cap with `safe_pay` and `pay_if_trusted` |
| `check_resource_decision` | Pre-payment decision for one x402 resource — `ALLOW_PAY` / `REFUSE` with the L0–L2 facts that produced it (0.2.0). Takes `amountUsd` / `maxPerTxUsd` / `minL1Deliveries` / `requireVet402Allow` and returns the server-applied `caller_policy` (2026-09-07). Pass `method` as GET or POST. `diagnose_at` uses that method when the URL is not in the catalog. The default is GET. |
| `diagnose_x402_url` | Read one unpaid 402 for an https URL before anyone pays. No key and no wallet. Pass `method` as GET or POST (default GET). vet402 fetches once and returns ALLOW, WARN, or BLOCK with one fix line per check. ALLOW means the format of the 402 passed. It is not a verdict that the URL is safe to pay. This tool does not pay and does not sign. |
| `wallet_status` | Local stdio server only: the wallet this server pays with. Its address, USDC balance, spending limits, and what can be spent now. It signs nothing (0.6.0) |
| `audit_seller_code` | Local stdio server only: static audit of seller x402 source on this machine (`path` root). A relative `path` starts at the folder in `VET402_START_DIR`. When that is not set, it starts at the folder the server runs in, which is your home folder with `cd ~`. Reads files under `path` only. Optional `live_url` adds the unpaid lint probe. The hosted stream at vet402.com/mcp does not expose this tool. No API key |

The full description of each tool, including how to read a `check_payee_trust` result, is in the
[package README](../packages/mcp-server/README.md#tools).

## Prerequisites

The verdict and payment tools work without a key. For `/decision` calls without a key, the first 1,000 calls per IP each UTC day are free. The score and attest tools need an API key: create one at [vet402.com/dashboard/keys](https://vet402.com/dashboard/keys).
(Self-hosting the API? `npm run api-key:create -- --owner-relation self` mints a database-backed key. `--owner-relation` is required.)

## Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`
(`%APPDATA%\Claude\claude_desktop_config.json` on Windows), then restart the app:

```json
{
  "mcpServers": {
    "vouch": {
      "command": "/bin/sh",
      "args": ["-c", "export VET402_START_DIR=\"$PWD\" && cd ~ && exec npx -y -p @vet402/mcp-server@0.6.0 vet402-mcp"],
      "env": {
        "VOUCH_API_URL": "https://vet402.com/api/v1",
        "VOUCH_API_KEY": "vouch_live_..."
      }
    }
  }
}
```

This block is for macOS and Linux. Keep the `cd ~` part: it starts the server in your home folder. On Windows, run `npm install -g @vet402/mcp-server@0.6.0` and use `"command": "vet402-mcp"` without `args`.

## Cursor

1. Open **Cursor Settings → MCP** (or edit `~/.cursor/mcp.json`)
2. Add the same `vouch` block as above
3. Restart Cursor or reload MCP servers
4. In Agent chat, the model can call:
   - `check_agent_trust`
   - `check_wallet_trust`
   - `check_payee_trust`
   - `explain_trust_score`
   - `attest_x402_payment` (after payment verification)
   - `check_resource_decision`
   - `pay_if_trusted`
   - `safe_pay`
   - `find_and_pay`
   - `diagnose_x402_url` (read one unpaid 402, no payment and no signature)
   - `audit_seller_code`
   - `wallet_status` (address, balance and limits of the wallet in the env, no payment and no signature)

## Verify before wiring it into a client

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' \
  | (cd ~ && VOUCH_API_KEY=vouch_live_... npx -y @vet402/mcp-server)
```

A `serverInfo` line on stdout means the server starts and speaks MCP.

## Environment variables

| Variable | Required | Default |
|---|---|---|
| `VOUCH_API_KEY` | No for `check_resource_decision`, `pay_if_trusted`, and `diagnose_x402_url` (key-less `/decision` at 60/min per IP, and the unpaid 402 read). Yes for the score and attest tools | — |
| `VOUCH_API_URL` | No | `https://vet402.com/api/v1` |
| `VOUCH_PAYER_PRIVATE_KEY` or `VET402_WALLET_FILE` | Only to pay on Base with `pay_if_trusted`, `safe_pay` or `find_and_pay`. One is enough: the private key, or the full path of a wallet file with the permissions 600 or 400 | — (without either, a payment on Base refuses with `payer_not_configured`) |
| `VOUCH_SOLANA_PAYER_SECRET_KEY` + `SOLANA_RPC_URL` | Only for `pay_if_trusted` with a base58 (Solana) `payee`; also `npm install @solana/web3.js` | — (such a call refuses with `payer_not_configured`; the Base payer is never used for a Solana payee) |
| `GRAPH_API_KEY` | Only for `pay_if_trusted` with `policy.evidence.source` `"subgraph"` / `"both"` | — (such a call refuses with `graph_key_not_configured`; the key is never a tool input) |
| `VET402_SPEND_DIR` | No | `~/.vet402/spend` (`off` disables the ledger; when spend rules are active, `off` also blocks signing). Values like `0`, `false`, or `none` refuse signing. With `off` here and `VET402_SPEND_RULES=off`, the server does not look at the default ledger. With `off` here, spend rules unset and no default spend-rules file, a default ledger that is corrupt, has another version or a wrong shape, or cannot be read because of file permissions or because its path is a folder does not stop the payment: each such call can sign, and its result names `spend_ledger_unreadable`, unless the ledger can be read and its bytes show `"rulesSeen": true`, which refuses signing. Any other failure to look at that file refuses signing. |
| `VET402_SPEND_RULES` | No | `~/.vet402/spend-rules.json` when present. Only `off` disables rules (`0` / `false` / `none` refuse signing). After rules were applied once, removing the default file refuses signing until the owner sets `off`. |
| `VET402_APPROVAL_LINK` | on when spend rules apply | When a spend rule or per-tx ceiling blocks payment, the server may call the public vet402 MCP `request_payment_approval` and return a browser link. Set to `off` to keep the old refusal only. |
| `VET402_APPROVAL_MCP_URL` | `https://vet402.com/mcp` | Streamable HTTP endpoint for approval requests. Tests point this at a local mock. |

> Version 0.1.0 defaulted `VOUCH_API_URL` to `http://localhost:3000/api/v1` — a
> development default that shipped by accident, so an installed server pointed
> at a port on the user's own machine. The configs above set the variable
> explicitly and are therefore correct on every version.

## Running against a local API

Point `VOUCH_API_URL` at your dev server and run the server from this repo:

```bash
cd packages/mcp-server && npm install && npm run build
```

```json
{
  "mcpServers": {
    "vouch-local": {
      "command": "node",
      "args": ["/absolute/path/to/vet402/packages/mcp-server/dist/index.js"],
      "env": {
        "VOUCH_API_URL": "http://localhost:3000/api/v1",
        "VOUCH_API_KEY": "vouch_live_..."
      }
    }
  }
}
```

## Same URL and duplicate payment

After an answer arrives, another call for the same URL can sign again as a new purchase. The server treats two calls as the same request only when the URL string, HTTP method, and body match. A trailing slash or a different query counts as a different URL. Two MCP servers on one machine that use the same spend ledger directory still sign at most once for the same request started together, because the shared ledger serializes inside its lock. Different hosts, different `VET402_SPEND_DIR` paths, or `off` do not share that ledger. After the first answer arrives, a later call with the same URL is a new purchase and can sign again, so two agents on the same URL can both pay when the first answer returns before the second payment signs. `allow_repeat_payment` on a tool call still buys again on purpose once an earlier payment finished or can no longer settle. When no spend rule is active and the ledger is corrupt, has another version or a wrong shape, or cannot be read because of file permissions or because its path is a folder, the payment goes ahead without this coordination and the result says spend_ledger_unreadable, unless the ledger can be read and its bytes show rules were used before (`"rulesSeen": true`), in which case this server does not sign. The payment also goes ahead without this coordination when no spend rule is active and the ledger lock stays held (`spend_ledger_busy`) or the ledger folder cannot be written (`spend_ledger_unwritable`), so a second call with the same request can then sign again. With `VET402_SPEND_RULES=off` and `VET402_SPEND_DIR=off`, the server does not peek at the ledger and those bytes do not block signing.

## Troubleshooting

| Issue | Fix |
|---|---|
| `missing_api_key` | A score or attest tool was called without `VOUCH_API_KEY` — the `env` block is missing the key, or the client did not pass it through (`/decision` tools work key-less) |
| `invalid_api_key` | Use a database-backed key, not `DEV_API_KEY` in production |
| Connection refused | `VOUCH_API_URL` points at localhost — set it to `https://vet402.com/api/v1`, or start the local API |
| MCP server not listed | Restart the client; verify the JSON parses and `cd ~ && npx -y @vet402/mcp-server` runs standalone |
| Tools return errors | Verify `VOUCH_API_URL` includes `/api/v1` and has no trailing slash |

## Use cases

- **Agent runtime**: check counterparty trust before initiating x402 payment
- **Development**: inspect ERC-8004 agent scores from Cursor without curl
- **Support**: explain why a wallet received WARN or BLOCK
