## 2027-01-01 Invoice store (S7-1)

- **What**: `invoices` table and `src/lib/invoices/`: create, take, release, paid, and a sweep that reads the chain. Nothing calls it yet: no route, no cron. SQL: `scripts/sql/2027-01-01-invoices.sql` (not applied to production).
- **Paid means**: the transfer is at least 12 blocks deep and its payer, seller, asset, amount and nonce are those of the invoice. The payment, the invoice and the ledger row are written in one statement.
- **Tests**: `tests/invoices.pg.test.ts` (S7-T32 runs every payment state, invoice state and chain answer), `tests/invoices-validation.test.ts`.
- **Names**: `payment_authorizations` and `x402_overage_payments` stand for `authorizations` and `ledger` in the design. The column is `state`.
- verified: unit
