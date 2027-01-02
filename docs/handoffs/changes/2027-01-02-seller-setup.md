## 2027-01-02 Where a shop is in its setup, and the one next thing

- `src/lib/seller-setup/plan.ts` has one pure function, `sellerSetup`. It takes what was read about one URL (the 402 terms, the Protect registration, receipts, the invoice page, the last purchase) and returns five steps in order and one next thing to do.
- A part that could not be read is `unread`. It is never counted as done or as missing.
- The setup is done only when every open part that was not skipped is done and the last purchase was delivered for a current offer, after the last change of those parts.
- No page or API uses it yet.

verified: unit, property
