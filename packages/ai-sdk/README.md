# @vet402/ai-sdk

```bash
npm install @vet402/ai-sdk @vet402/sdk ai
```

```ts
import { vet402PayTool } from "@vet402/ai-sdk";

const payTool = vet402PayTool({ account, allowedHosts: ["seller.example"] });
```

Expose vet402-checked x402 payments as a Vercel AI SDK tool.

## Links

- [vet402](https://vet402.com)
- [Public ledger of paid x402 sellers](https://vet402.com/observatory)
- [API docs](https://vet402.com/docs/api)
- [`@vet402/sdk`](https://www.npmjs.com/package/@vet402/sdk): the `pay()` this package wraps
- [Source and issues](https://github.com/vet402/vet402)
