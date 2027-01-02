## 2027-01-02 A file store, a chain and an x402 shop for the one-approval runner

- `packages/sdk/src/one-approval/store-file.ts` keeps each revision of a purchase as its own file. A file is created with `link` and is never changed, so of several processes that write the same revision one wins. There is no lock to leave behind.
- `chain-viem.ts` reads the allowances and receipts and sends one call through viem. It checks the chain id of both clients before it sends, and it returns the hash without waiting.
- `seller-x402.ts` takes one exact USDC offer with the price and recipient of the purchase, signs it once and reports `settled` only for a 2xx answer with a transaction on the same network. A 202 means accepted and still open, so it stays `unknown`. Everything after the signature that is not clear is `unknown`.
- None of them is in the `exports` of the package, and only tests call them.

verified: unit, integration (local chain, a mock token, and a shop that settles with a plain transfer)
