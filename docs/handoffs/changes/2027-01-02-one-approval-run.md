## 2027-01-02 One step at a time from one approval to a payment or a return

- `packages/sdk/src/one-approval/run.ts` takes one purchase one step further on each call: pull the exact price with Permit2, call the shop, or send the money back to the owner. `runOneStep` is exported from that module only. `packages/sdk/src/index.ts` and the `exports` of `package.json` do not name it, and only tests call it. `validateTerms` accepts Base Sepolia only.
- Every send is written to the store as `sent` before it goes out. When the process dies after that, or another process wrote first, the next call does not send again. An unclear result asks a person.
- The stored purchase names the terms it started under. Later calls with other terms stop, so the money can only go back to the owner who gave the approval.
- Money goes back to the owner only when the shop call says that no payment can arrive later.

verified: unit, integration (Permit2 bytecode on a local chain)
