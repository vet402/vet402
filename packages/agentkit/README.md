# @vet402/agentkit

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
