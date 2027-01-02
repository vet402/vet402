## 2027-01-02 Find a local day with one clock

- `packages/sdk/src/scored-buyer/local-day.ts` makes one formatter for a whole search. Before, it made one for every hour it looked at, and the SDK tests spent most of their time there. The windows it returns did not change.
- `packages/sdk/test-mutations.mjs` runs `scored-buyer-run` in its later group, and prints why a test failed when the tree is not green after restoring. Every mutation still has to fail a test.

verified: unit, differential
