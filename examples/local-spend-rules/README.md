# x402: local spend rules before payment creation

This example registers local spend caps on `x402Client.onBeforePaymentCreation`. x402 calls the hook after it picks a payment requirement and before the wallet scheme signs. A blocked payment returns `{ abort: true, reason }`, so nothing is signed and nothing is sent. It makes no network calls of its own.

A payment that was created counts toward the caps, even if the seller never settles it. Daily caps use a rolling 24-hour window from the payment time, not calendar midnight.

Save the following as `rules.json` with mode `0600`. The loader rejects the file when the group or others can write it, or when they can write the directory that contains it.

Write each `perHost` key as the host the URL parser gives, without a port or a trailing dot, for example `seller.example`, `xn--bcher-kva.example`, `127.0.0.1` or `[::1]`. Write each `perResourceId` key as the full URL with that host, including the path and query, and leave out user names, passwords, the fragment and a default port. For `https://u:p@Seller.Example.:443/api#top` the key is `https://seller.example/api`. The loader rejects the file when a key is spelled any other way.

```bash
cd examples/local-spend-rules
npm install --ignore-scripts
npm test
umask 077
chmod go-w .
mkdir -p ledger
cat > rules.json <<'EOF'
{
  "version": 1,
  "rules": {
    "maxPerDayUsd": 5,
    "maxPerTxUsd": 0.25,
    "maxCountPerHour": 30,
    "perHost": { "seller.example": { "maxPerDayUsd": 1 } },
    "denyPayTo": []
  }
}
EOF
chmod 600 rules.json
SPEND_RULES_FILE=./rules.json SPEND_LEDGER_DIR=./ledger npm run dry-run -- ./test/fixtures/sample-402.json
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