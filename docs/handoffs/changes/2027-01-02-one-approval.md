## 2027-01-02 One-approval Permit2 helpers (isolated, unpublished)

- **What**: Added pure `packages/sdk/src/one-approval/*` modules for Base Sepolia terms checks, Permit2 `PermitSingle` EIP-712, pull planning, flow `nextAfter`, and revoke calldata. Tests live in `packages/sdk/test/one-approval.test.mjs`.
- **Why**: Stage-a spike for S17 single-signature spend caps before wiring buy entry or MCP tools.
- **Impact**: Not exported from `@vet402/sdk` (`index` / `package.json` unchanged). Nothing in the app calls these helpers yet.

A payment that was refused before it was sent, after the pull, returns the money to the owner. Taking the permission back needs the nonce to move as well as `lockdown`, because a permit that is signed and not sent yet stays valid until its deadline.

verified: unit, integration (Permit2 bytecode on a local chain)
