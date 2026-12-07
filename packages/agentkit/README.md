# @vet402/agentkit

Check an x402 seller before your agent pays: read vet402 purchase records and an ALLOW, WARN, or BLOCK recommendation from purchases vet402 makes with its own funds.

Coinbase AgentKit action that runs vet402 checks, then pays through payOrRefuse only after checks pass.

## Answer pages

- https://vet402.com/x402/check-a-seller
- https://vet402.com/docs/mcp
- https://vet402.com/x402/agent-payment-safety
- https://vet402.com/observatory

```bash
npm install @vet402/agentkit @vet402/sdk @coinbase/agentkit
```

```ts
import { vet402ActionProvider } from "@vet402/agentkit";

const provider = vet402ActionProvider({ account, allowedHosts: ["seller.example"] });
```

Register a Coinbase AgentKit action that calls `pay()` from `@vet402/sdk`.

## Links

- [vet402](https://vet402.com)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [API docs](https://vet402.com/docs/api)
- [`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk): the `pay()` this package wraps
- [Source and issues](https://github.com/vet402/vet402)
