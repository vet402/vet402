## 2027-01-02 One sheet for a one-approval goal

- `packages/sdk/src/one-approval/goal-sheet.ts` reads a goal, its jobs and the kept answers, and lists every shop that was tried with what the chain shows for it.
- Totals: paid to shops, returned to the owner, held by the agent and left of the approval. A total with an unknown part is null.
- It only reads, and it is not exported from the package yet. The signed per-purchase sheet is not attached, because the goal does not record when an offer was read.
