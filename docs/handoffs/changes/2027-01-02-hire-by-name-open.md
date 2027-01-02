## 2027-01-02 Opening a sub-contract by name, and a mandate that names its issuer, not connected yet

- `matchIssuer` accepts mandate.v2 when the issuer address recovers from the EIP-712 v2 digest and differs from the delegate.
- `openSubcontract` locks one payee for a name and takes the amount out of the parent. One request never holds money for two payees at once.
- `beforeSigning` reads the offer again, and on `ok: true` returns the payee and the most that may be signed. Neither function signs or uses the network.
- Nothing is exported from the SDK index, package exports, or API routes yet.
