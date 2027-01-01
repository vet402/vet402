## 2027-01-02 Payment request page and its x402 entry (S7-2b), off

- `GET /inv/{id}` answers the page with a 402 for an open request and takes the payment, and `/inv/{id}/offer.json` gives the same terms signed with `INVOICE_OFFER_SIGNING_KEY`. Both answer 404 without a database read unless `INVOICE_PAGES_ENABLED` is on.
- A request becomes paid only from the chain read of `resolveInvoicePayment`, the same decision as the sweep.
- verified: unit, Postgres
