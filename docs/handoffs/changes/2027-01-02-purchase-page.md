## 2027-01-02 One HTML page for one purchase

- `packages/sdk/src/purchase-sheet/page.ts` adds `purchasePage`. It runs `purchaseSheet` on a copy of the parts and returns one HTML file: the outcome in a sentence, the amounts, each record with what was compared, the notes, and the records as JSON with the hash of the sheet.
- The file has no script and loads nothing. Control, direction and zero-width characters are written out. A URL is shown as it was compared, and it is a link only when it is plain ASCII without a user name. Otherwise its host is named in ASCII.
- An amount is called USDC only for a token the SDK knows as USDC. An amount that is not known says so.
- The page says that it did not read the chain and did not check signatures or finality. It repeats what the records it was given say.
- No page, command or server uses it yet.

verified: unit, property
