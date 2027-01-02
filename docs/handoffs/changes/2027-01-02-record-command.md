## 2027-01-02 One purchase as one HTML file from the command line

- `npx vet402 record <receipt.json> --journal <folder>` reads a saved safePay receipt and the payment journal, reads the chain through the RPC passed with `--rpc`, and writes one HTML page. It pays nothing, reads no key and changes no journal file.
- `@vet402/sdk/purchase-record` is a new entry with `gatherPurchase`, `purchaseSheet` and `purchasePage`. The main entry of the package is unchanged.

verified: unit, integration
