## 2027-01-02 Read on the chain what became of a forecast payment

- `packages/sdk/src/scored-buyer/read-payment.ts` has `paymentReader`, the `readPayment` of `forecastPayer`. It reads at one final block, which it names by number. An authorization that was not used gives `found: false` and the time of that block. One that was used gives the address and the amount of its transfer. Anything unclear gives null.
- The rule for which transfer belongs to an authorization is now in `packages/sdk/src/purchase-sheet/payment-log.ts`, and `gather.ts` uses it too. What `gather.ts` answers did not change.
- It is not connected to anything yet, and the package does not export it.

verified: unit
