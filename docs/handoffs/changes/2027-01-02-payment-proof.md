## 2027-01-02 A payment proof that the payer can take back (SDK code, not wired in)

`packages/sdk/src/payment-proof/` lets the wallet that paid show one reader that it paid. The payer chooses which of the seven fields to show. The network and the transaction are shown each time, and the other five can be hidden behind a salted hash.

- `create.ts` makes the proof and the data to sign. It takes no key and returns the hidden values apart from the proof.
- `verify.ts` recovers the payer from the signature, checks the reader's name and the time, and looks for one token movement in the transaction that left the payer and agrees with each shown field. A hidden field is reported as hidden and is not compared.
- A proof runs out after 15 minutes. With an address for a revocation list it can last 30 days, and then the reader needs a list that the payer signed within the last day. An older list than one seen before is refused.

Limits: plain wallets only, because contract wallets need a chain read. Between two lists a revoked proof still passes until the reader gets the newer list, and a reader that has checked a proof can keep what it saw.

It reads no network, file, clock or environment. `index.ts`, the package exports, the API and MCP do not use it yet. It holds no right to move money.

verified: unit
