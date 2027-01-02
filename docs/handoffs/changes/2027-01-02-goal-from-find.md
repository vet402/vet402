## 2027-01-02 Shops from the vet402 search and kept answers for one-approval goals

- `packages/sdk/src/one-approval/candidates-find.ts`: one free search on the approved network and token, then the live 402 of up to ten shops, read at the same time and without paying. Price and payee are the live ones.
- `packages/sdk/src/one-approval/delivery-answer.ts`: keeps each paid answer with its body in one file and says delivered, not_delivered or unknown.
- Both are parts for `runGoalStep` and are not exported from the package yet.
- `find-and-pay.ts` now exports `readSource` and `candidateKey` for them. Nothing else in it changed.
