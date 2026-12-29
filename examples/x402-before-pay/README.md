# x402: a counterparty check before payment creation

This example plugs a check into the hook that `@x402/fetch` already has, `x402Client.onBeforePaymentCreation`. x402 calls the hook after it has picked the payment requirement and before the scheme signs. When the check returns `{ abort: true, reason }`, x402 stops with `Payment creation aborted: <reason>` and nothing is signed or sent.

The check has a plain shape, so any provider fits:

```ts
type CounterpartyCheck = (ctx: PaymentCreationContext) => Promise<{ allow: true } | { allow: false; reason: string }>;
```

`vet402Check` is one implementation. It looks up the URL of the 402 with `check()` from the `vet402` package (no API key, and the first 1,000 calls per IP each UTC day are free) and aborts when:

- vet402 answers `BLOCK`, or
- vet402 has a delivered purchase on the same network and its `payTo` differs from the `payTo` in the 402.

`UNKNOWN` (no record) and `WARN` pass. One line in `src/check.ts` changes each of them to abort. A check that throws, or takes longer than 3 seconds, aborts by default (`onTimeout: "allow"` changes that).

## Files

| File | What it does |
|---|---|
| `src/check.ts` | `CounterpartyCheck`, `vet402Check` and `withCounterpartyCheck(client, check)` |
| `src/dry-run.ts` | Reads the 402 of a URL and runs the check. Signs nothing and pays nothing |
| `src/testnet.ts` | Base Sepolia (`eip155:84532`). Pays only when the check allows. Needs a testnet key |
| `test/check.test.ts` | With a fake scheme in place of a wallet: block, throw and timeout abort before signing, allow signs |

## Run

```bash
cd examples/x402-before-pay
npm install
npm test
npm run dry-run -- https://x402.tbs-digital.com/weather/current
```

`dry-run` prints the network, `payTo` and amount from the 402, then the verdict, for example `{"allow":true}` or `{"allow":false,"reason":"vet402 BLOCK ..."}`. The verdict for a live URL changes as the record changes.

To pay on Base Sepolia with the check in place:

```bash
EVM_PRIVATE_KEY=0x... npm run testnet -- <x402 url on Base Sepolia>
```

Use a testnet wallet only.

## Where this sits next to spend controls

`spendControls` and `registerPolicy` in `x402Client` handle static caps and asset lists, and they run before this hook. This hook is for a check that needs an outside answer about the counterparty at the moment of payment.
