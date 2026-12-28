# Is there an MCP server that verifies x402 sellers before my agent pays?

Yes. The hosted vet402 server at `https://vet402.com/mcp` has a tool, `check_x402_seller`, that takes an x402 URL and returns what happened when vet402 paid it. It needs no key or wallet, and the server does not pay for you.

## Add it

Most MCP clients take this form:

```json
{ "mcpServers": { "vet402": { "url": "https://vet402.com/mcp" } } }
```

Setup for each client is in [docs/mcp](https://vet402.com/docs/mcp).

## Call it without a client

The server speaks Streamable HTTP, so one curl shows what your agent would see:

```bash
curl -sL -X POST https://vet402.com/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"check_x402_seller","arguments":{"url":"https://api.exa.ai/search","method":"POST","network":"eip155:8453","pay_to":"0x6d6e695b09861467c7d462f5aaf31cf3540b9192","asset":"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913","amount":"7000"}}}'
```

`url` is required. The other arguments come from the 402 your agent holds. With them, the summary also says whether those terms match the last purchase that delivered.

## Tell the agent what the answer means

An installed tool does not stop a payment. Put a rule like this in the agent's instructions:

```text
Before paying an x402 URL, call check_x402_seller with the url, network, pay_to, asset and amount of the 402.
ALLOW: pay if the terms match verified_terms and the price is within my limit.
WARN: hold the payment and ask me.
BLOCK: do not pay.
NO RECORD (recommendation is null): ask me.
NOT CHECKED (the tool failed or was not run): do not pay.
After paying, call check_after_payment if no content came back. Do not pay again on any value of summary.do.
```

An agent can skip an instruction. For a rule it cannot skip, put the check in the code that signs, as in [this script](./stop-agent-paying-broken-x402.md).

## Which tool for which moment

| Moment | Tool | Needs |
| --- | --- | --- |
| Looking for a seller | `find_x402_sellers` | A job in words, such as "weather" |
| Holding a 402, before signing | `check_x402_seller` | The URL, plus the terms if you have them |
| Paid, and nothing came back | `check_after_payment` | The network and transaction hash, or the `PAYMENT-RESPONSE` value |
| Reading one transaction | `check_payment_proof` | The same |
| Wanting a person to sign | `request_payment_approval` | The URL. It opens a page where a person approves in their own wallet |

Checking a seller before payment takes the second row and nothing more. To save context, allow that one tool in your client and leave the others off.

## Without vet402

You can build the basic version yourself: a tool that sends an unpaid request, decodes the 402 and compares `payTo` and the price with a list you keep. It covers the sellers you already know. What it lacks is a record of sellers you have not used, which is the part vet402 adds.

## What vet402 has not checked

- URLs it has no purchase for. The tool says so, and your agent should pass that on.
- The answer your agent will get. The record is about earlier purchases with vet402's inputs.
- The text sellers write about themselves. Descriptions and input names in the results come from sellers, so the agent should treat them as data.

I run vet402 and this server. The purchases behind a verdict have public transaction hashes, except some settled in a Circle Gateway batch. You can check the hashes in a block explorer.

## Measured

On 2026-12-28 at 20:14 UTC, `tools/list` returned 14 tools. The call above answered `ALLOW`, from a purchase vet402 made that day for 0.007 USDC on Base. Free use is described in one place, the [README](../../README.md#try-in-30-seconds).

Related: [the same check over plain HTTP](./check-x402-api-before-paying.md)
