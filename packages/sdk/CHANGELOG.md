# @vet402/sdk

## 0.12.0

- **Breaking (Solana):** `peerDependencies["@solana/web3.js"]` is now `^3.2.1`. Pin web3.js v1 callers must stay on `@vet402/sdk@0.11.0` or upgrade web3.js and make `Keypair.fromSecretKey` / `VersionedTransaction.sign` async at call sites.
- `spl-token-lite` parity tests use an isolated web3.js v1 + `@solana/spl-token` oracle under `tests/fixtures/solana-web3-v1-oracle` (the library does not accept v3 `PublicKey` instances).
- JSDoc for `svmAccountFromKeypair` now shows `await Keypair.fromSecretKey` (web3.js v3).

## 0.11.0

- Adds `findAndPay`. It reads the free `GET /api/v1/find` list for a job string or a source URL, then calls `safePay` on each row. A row vet402 stops is not paid. The next row is tried only when this row was not signed. Once this call has signed, it stops and returns the nonce, the transaction and the response facts, including when the answer arrived, when it did not, and when a 402 or `success: false` names no transaction. The payment request is aborted when that wait is interrupted. The same URL and request are not signed twice, in one call or across calls (`signatureStore`, default in-memory). A later call that finds an unresolved signature returns that evidence and does not sign another row.
- Adds `vet402BeforePaymentHook` for `x402Client.onBeforePaymentCreation` and `vet402OnPaymentRequested` for an MCP client. Both post the 402 to `/api/v1/check/presign`. The x402 hook checks the accept the client has selected. The MCP hook cannot see that choice, so it allows terms only when every accept has `terms_match: true`. A mix is false. Unknown and unreadable follow `onUnknown` and `onLookupError`, as `vet402BeforePay` does. `@x402/core` is an optional peer and is not imported.
