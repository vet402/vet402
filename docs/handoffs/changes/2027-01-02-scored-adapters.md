## 2027-01-02 A weather archive reader and a payer for the scored buyer

- `packages/sdk/src/scored-buyer/observe-archive.ts` answers one window from one saved archive file: the first one that ends three hours or more after the window. A later file with corrected values does not change an answer. A damaged file is an error, and no other file is tried.
- `packages/sdk/src/scored-buyer/pay-forecast.ts` makes one `safePay` call for one shop, station and date, always under the same idempotency key and with the fallback to other shops off. A payment that may still arrive, or whose amount is not clear, is `unknown`.
- Its `settle` never pays. It reads the payment journal and the chain. An authorization that was not used counts as not paid only after a final block past its end.
- Neither file is in the package exports, and nothing runs them yet.

verified: unit, integration
