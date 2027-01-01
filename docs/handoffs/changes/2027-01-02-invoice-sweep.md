## 2027-01-02 Invoice sweep route (S7-2a), off

- `src/lib/invoices/chain-reader.ts` reads one payment from the chain, and `GET /api/cron/invoice-open-rows` runs the sweep. Without `INVOICE_PAGES_ENABLED=1` the route reads neither the database nor a chain.
- The seller wallet is checked against the same list as `pay_to_flags` of the check (`payToFlagsOf`).
- Not in `vercel.json` yet. Line to add with the table: `{ "path": "/api/cron/invoice-open-rows", "schedule": "*/5 * * * *" }`.
- verified: unit
