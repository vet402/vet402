## 2026-12-31 Public sort order (sort-order-0101)

- Non-finite numeric compares count as 0, including alternative delivery times and verified payee times. Lookalike JS sort ends on endpoint id. Seller purchase rows end on purchase id. Sellers-feed ties break with `p.id DESC NULLS LAST, a.endpoint_id ASC`.
- Public SQL and JS sorts gain a unique trailing column on the live feed, after-pay, dashboard, observatory reader and export, resolve listings, sellers board, and MCP. Payment, ledger, and cron next-row picks are unchanged, including l1-runner, settlement ingest, reprobe priority, and priority retest.
- Tests: `tests/sort-order-public-tie-1231.test.ts` calls the product compare functions with both input orders.