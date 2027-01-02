## 2027-01-02 One-approval Permit2 helpers (isolated, unpublished)

- **What**: Added pure `packages/sdk/src/one-approval/*` modules for Base Sepolia terms checks, Permit2 `PermitSingle` EIP-712, pull planning, flow `nextAfter`, and revoke calldata. Tests live in `packages/sdk/test/one-approval.test.mjs`.
- **Why**: Stage-a spike for S17 single-signature spend caps before wiring buy entry or MCP tools.
- **Impact**: Not exported from `@vet402/sdk` (`index` / `package.json` unchanged). Nothing in the app calls these helpers yet.

A permit is signed for what is left under the terms, and only when the amount stored in Permit2 is zero and no earlier signature is unused. An amount above zero blocks it even after its end, because the clock here and the clock of the chain can differ. Permit2 replaces the amount instead of adding to it, so a second permit for the full amount would allow more than the owner approved.

`nextAfter` answers `return_to_owner` with the pulled units when a pull is confirmed and the payment was refused before it was sent. The caller sends the money back.

`nextRevokeStep` gives the owner one transaction at a time. The caller sends it, reads the chain again and asks again until the answer is `done`. Unused signatures go first (`invalidateNonces`), then the amount (`lockdown`). When the record of signed permits cannot be read, it still closes an open amount, and the answer after that is `unreadable` until the record is read. It works after the terms end. The approval of the token to Permit2 stays, because other payments may use it.

verified: unit, integration (Permit2 bytecode on a local chain)
