# x402: local spend rules before payment creation

This example registers local spend caps on `x402Client.onBeforePaymentCreation`. x402 calls the hook after it picks a payment requirement and before the wallet scheme signs. A blocked payment returns `{ abort: true, reason }`, so nothing is signed and nothing is sent. It makes no network calls of its own.

A payment that was created counts toward the caps, even if the seller never settles it.

Example rules file (`0600` permissions):

```json
{
  "version": 1,
  "rules": {
    "maxPerDayUsd": 5,
    "maxPerTxUsd": 0.25,
    "maxCountPerHour": 30,
    "perHost": { "api.example.com": { "maxPerDayUsd": 1 } },
    "denyPayTo": []
  }
}
```

```bash
cd examples/local-spend-rules
npm install --ignore-scripts
npm test
SPEND_RULES_FILE=./rules.json SPEND_LEDGER_DIR=./ledger npm run dry-run -- ./sample-402.json
```

```ts
import { x402Client } from "@x402/fetch";
import { withSpendRules } from "./src/hook.ts";

const client = withSpendRules(new x402Client(), {
  rulesFile: "/path/to/rules.json",
  historyDir: "/path/to/ledger-dir",
  payer: walletAddress,
});
```

This hook does not read wallet balances and does not judge seller reputation. For a counterparty check that calls vet402, see [x402-before-pay](../x402-before-pay).