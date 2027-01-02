## 2027-01-02 One-approval terms can name USDC on Base, Celo and Avalanche

- `validateTerms` in `packages/sdk/src/one-approval` accepts those chains only with `{ allowMainnet: true }`. Without it, Base Sepolia stays the only chain. The limits per approval are unchanged.
- The payment to a shop is signed with the USDC domain of its chain. `packages/sdk/test/one-approval-chains.test.mjs` compares each domain with the DOMAIN_SEPARATOR that the real contract returned on 2027-01-02, and runs the flow on a local chain with each chain id.
- The package does not export these parts, and they have not run on a production chain.
