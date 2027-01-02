## 2027-01-02 Name resolution and payee lock for hire-by-name, not connected yet

- `packages/sdk/src/hire-by-name/resolve-name.ts` and `lock.ts` parse a single canonical name, match registry and live 402 offers exactly, and freeze url, network, asset, and pay_to in a content hash.
- Human-facing name and description fields stay in `untrusted_text` only. They do not change the binding or the hash.
- The ledger now reads each input field once. Opening a hold and marking it for signing end with a reason when an input cannot be read. The moves that end a hold do not look at the clock or the revocation.
- The package still does not export these modules. No payment path, API, or page calls them.
