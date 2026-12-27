# Installing the vet402 MCP server

vet402 runs a hosted MCP server at `https://vet402.com/mcp` (Streamable HTTP). There is nothing to clone, build or install, and no API key or wallet is needed. Without a key, calls to tools other than `check_x402_seller` count toward the first 100 free calls per IP each UTC day. The server holds no wallet key and signs nothing. `request_payment_approval` opens a page where a person can sign one payment on Base from their own wallet.

## Cline

Add this entry to `cline_mcp_settings.json` (Cline: MCP Servers, then Configure MCP Servers):

```json
{
  "mcpServers": {
    "vet402": {
      "type": "streamableHttp",
      "url": "https://vet402.com/mcp",
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Keep `"type": "streamableHttp"`. Cline reads a `url` entry with no type as SSE.

## Other MCP clients

Any client that supports remote Streamable HTTP servers can use the same URL:

```json
{
  "mcpServers": {
    "vet402": { "type": "http", "url": "https://vet402.com/mcp" }
  }
}
```

Claude Code: `claude mcp add --transport http vet402 https://vet402.com/mcp`

## Check that it works

After the server shows as connected, `tools/list` returns these 14 tools, in this order:

| Tool | What it returns |
|---|---|
| `find_x402_sellers` | x402 listings matching `query`, with the same Wilson ranking as `GET /api/v1/find` |
| `gateway_pay_plan` | The Circle Gateway USDC balance of a wallet address and the catalog sellers it could pay. It does not sign or move funds |
| `check_x402_seller` | What happened each time vet402 paid one x402 URL: chain, whether content came back, and the transaction |
| `check_my_x402_endpoint` | The record for the listings on one seller host |
| `check_payment_proof` | Reads a `PAYMENT-RESPONSE` header on its chain and returns from, to, asset and amount |
| `check_after_payment` | After your wallet paid: the chain read, whether the recipient matches a catalog payTo, and vet402's own delivery counts. vet402 does not refund that payment |
| `check_8004_agent` | One ERC-8004 feedback proofOfPayment re-read on Base (same as `GET /api/v1/erc8004/check`) |
| `check_nearai_attestation` | The latest NEAR AI TEE snapshot after vet402 re-runs the published verification steps |
| `check_concordium_agent` | The CIS-8004 badge and the vet402 verdict for one Concordium testnet agent |
| `get_purchase_receipts` | Signed receipts of purchases vet402 made |
| `safe_pay_plan` | A plan your own wallet can sign. This tool does not pay |
| `request_payment_approval` | Not read-only. Opens a payment request, up to 5 USDC on Base, that a human signs at the returned `approval_url` |
| `get_payment_approval` | Not read-only. Returns the status of that request, and once the payment header the human signed |
| `check_github_repo` | x402 code findings and known advisories for one public GitHub repository |

A quick test prompt: "Use find_x402_sellers with the query weather."

The same data is available without MCP at `https://vet402.com/api/v1/check?url=<x402 URL>`. Method and data license: https://vet402.com/observatory/methodology
