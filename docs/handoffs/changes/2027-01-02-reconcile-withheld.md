## 2027-01-02 Payer reconcile possible withheld rows

Robinhood delivery roots can publish index-only leaves before sellers are notified. Payer reconcile treated matching on-chain transfers as unrecorded because those rows have no settlement tx hash to match.

The external Robinhood ledger load now counts withheld leaves whose UTC day falls in the reconcile window. Reconcile subtracts up to that count from surplus unrecorded transfers as `possibleWithheld` (not proof that each transfer matches a withheld row). Remaining surplus still alerts as unrecorded. Unavailable external ledgers behave as before. When an alert remains, it names every surplus transfer.

verified: unit
