## 2027-01-02 Create, cancel and list payment requests with a wallet signature (S7-3), off

- `POST /api/v1/payment-requests`, `/cancel` and `/list` take a signature of the receiving wallet and need no account. The same signed body returns the same request. They answer 404 unless `INVOICE_PAGES_ENABLED` is on.
- The payment page shows the exact USDC amount, and every refusal carries `message` and `documentation`.
- verified: unit, Postgres
