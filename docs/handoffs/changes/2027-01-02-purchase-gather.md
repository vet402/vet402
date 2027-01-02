## 2027-01-02 Read the records of one purchase for its sheet

- `packages/sdk/src/purchase-sheet/gather.ts` adds `gatherPurchase`. It takes the buyer's signed receipt and the journal record of one `safePay` payment, reads the payment and a transfer back from the chain, and returns the parts for `purchaseSheet`.
- "Not on the chain" and "could not be read" are separate notes. No refund is said only after every block since the payment was read.
- A transfer back names no purchase, so a refund is matched by token, shop and payer, and a note says so.
- `purchaseSheet` now accepts an answer whose hash or length is not known.
- No page, command or server uses it yet.

verified: unit
