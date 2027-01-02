## 2027-01-02 A budget ledger for work that is handed on, not connected yet

- `packages/sdk/src/hire-by-name/` holds pure functions that split one mandate's budget among up to three levels of holds. A child never gets more than its parent has left, and only a hold that was never signed gives its amount back.
- `applyOp` saves one step with compare-and-swap. Any answer other than `ok: true` means that nothing may be signed.
- The package does not export it, and no payment, API or page calls it.
