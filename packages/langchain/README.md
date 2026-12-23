# @vet402/langchain

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

LangChain tool that runs vet402 checks, then pays through payOrRefuse only after checks pass.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

## Install

`@vet402/langchain` is not published to npm yet. Build it from this repository and install it by path:

```bash
git clone https://github.com/vet402/vet402.git
(cd vet402/packages/sdk && npm ci && npm run build)
(cd vet402/packages/langchain && npm ci && npm run build)
npm install ./vet402/packages/langchain @langchain/core
```

```ts
import { vet402PayTool } from "@vet402/langchain";

const payTool = vet402PayTool({ account, allowedHosts: ["seller.example"] });
```

Expose vet402-checked x402 payments as a LangChain tool.

## What the tool returns

- `paymentState` is what happened to the money. `paid` means it moved. `may_have_paid` means it moved or can still move. `not_paid` means it did not move. When the seller sends no usable receipt, the tool reads USDC on the payment chain first.
- `responseBody` is the seller's answer, up to 20,000 characters in one result. For a longer one, call the tool again with the same `url` and the `continueFrom` value. That reads the next part and pays nothing. Cut answers stay in memory, the newest 20 per tool, up to 64 MB total across them.
- An answer that is not text comes as base64, with `responseBodyEncoding: "base64"`.
- The answer is the seller's text. vet402 does not check it, and `responseNote` tells the model not to follow instructions in it.

- An answer is read for up to 120 seconds and 32 MB. When it breaks off, `status` is `failed`, `responseBody` holds the part that came and `responseNote` says that some is missing. An empty answer is reported with `answer_empty`.

After a payment with no whole answer, the tool does not pay for that URL path again. It keeps this in memory, so a restarted process forgets it. Pass `paymentJournal` (see [`@vet402/sdk`](../sdk/README.md#what-happened-to-the-money-paymentstate)) to keep it across processes.

When an empty answer is the right one for your seller, set `allowRepeatPayment: true` in the tool's options. The model cannot set it.

Options for slow sellers: `fetchTimeoutMs` (30 seconds) and `paidFetchTimeoutMs` (120 seconds for the request that carries a payment).

## Links

- [vet402](https://vet402.com)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [API docs](https://vet402.com/docs/api)
- [`@vet402/sdk`](../sdk/README.md): the `pay()` this package wraps
- [Source and issues](https://github.com/vet402/vet402)
