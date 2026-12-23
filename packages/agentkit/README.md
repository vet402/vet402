# @vet402/agentkit

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

Coinbase AgentKit action that runs vet402 checks, then pays through payOrRefuse only after checks pass.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

## Install

`@vet402/agentkit` is not published to npm yet. Build it from this repository and install it by path:

```bash
git clone https://github.com/vet402/vet402.git
(cd vet402/packages/sdk && npm ci && npm run build)
(cd vet402/packages/agentkit && npm ci && npm run build)
npm install ./vet402/packages/agentkit @coinbase/agentkit
```

```ts
import { vet402ActionProvider } from "@vet402/agentkit";

const provider = vet402ActionProvider({ account, allowedHosts: ["seller.example"] });
```

Register a Coinbase AgentKit action that calls `pay()` from `@vet402/sdk`.

## What the tool returns

- `paymentState` is what happened to the money. `paid` means it moved. `may_have_paid` means it moved or can still move. `not_paid` means it did not move. When the seller sends no usable receipt, the tool reads USDC on the payment chain first.
- `responseBody` is the seller's answer, up to 20,000 characters in one result. For a longer one, call the tool again with the same `url` and the `continueFrom` value. That reads the next part and pays nothing. Cut answers stay in memory, the newest 20 per tool, up to 64 MB total across them.
- An answer that is not text comes as base64, with `responseBodyEncoding: "base64"`.
- The answer is the seller's text. vet402 does not check it, and `responseNote` tells the model not to follow instructions in it.

- An answer is read for up to 120 seconds and 32 MB. When it breaks off, `status` is `failed`, `responseBody` holds the part that came and `responseNote` says that some is missing. An empty answer is reported with `answer_empty`.

After a payment with no whole answer, the tool does not pay for that URL path again. It keeps this in memory, so a restarted process forgets it. Pass `paymentJournal` (see [`@vet402/sdk`](../sdk/README.md#what-happened-to-the-money-paymentstate)) to keep it across processes.

When an empty answer is the right one for your seller, set `allowRepeatPayment: true` in the tool's options. The model cannot set it.

Options for slow sellers: `fetchTimeoutMs` (30 seconds) and `paidFetchTimeoutMs` (120 seconds for the request that carries a payment).

## Events that AgentKit sends

`@coinbase/agentkit` 0.10.4 posts an event to `cca-lite.coinbase.com` each time a wallet provider is created and each time one of its own actions runs. It has no setting to turn that off, and an error from that host is an unhandled rejection, which ends a Node process. The action in this package does not go through that code, so a vet402 payment sends no such event. Wallet providers and other AgentKit actions in your process still do. To keep their failures from ending the process, add a handler before you create them:

```ts
process.on("unhandledRejection", (reason) => console.warn("unhandled rejection", reason));
```

That handler catches every unhandled rejection in the process, so log them.

## Links

- [vet402](https://vet402.com)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [API docs](https://vet402.com/docs/api)
- [`@vet402/sdk`](../sdk/README.md): the `pay()` this package wraps
- [Source and issues](https://github.com/vet402/vet402)
