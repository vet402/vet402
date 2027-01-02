## 2027-01-02 One sheet for one purchase, compared from separate records

- `packages/sdk/src/purchase-sheet/sheet.ts` adds `purchaseSheet`. It takes the signed price and up to six more records of the same purchase (the vet402 answer, the human approval, the transfer on the chain, the answer received, the delivery proof, the refund) and says for each one what agrees, what differs and what was not compared.
- An amount the records do not show is null. `"0"` returned is written only when the caller looked for a refund and found none.
- Times from different clocks may be 30 seconds apart. Signatures and finality are checked by the caller and passed in.
- Nothing imports this file yet. It is not in the `exports` of the package, and it makes no request and no payment.

verified: unit, property
