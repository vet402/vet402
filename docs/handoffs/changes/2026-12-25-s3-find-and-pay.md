## 2026-12-25 S3 find_and_pay MCP tool

Adds the local stdio tool `find_and_pay` (`quoteFindAndBuy` / `buyFindAndBuy` from `@vet402/sdk` 0.14.0).

- Quotes persist under `~/.vet402/spend/quotes/` (same spend directory as the ledger).
- Buy refuses when the spend ledger is unavailable. Quote still probes sellers without signing when the spend directory is off; the quote is not saved and has no `quote_id`.
- Session spend uses the same in-process cap as `safe_pay` via `mcpSessionSpendBridge` → `tryReserveSessionSpend`.
- A repeat of the same job signs nothing: `previous_payment_pending` while the first can still settle, `previous_payment_settled` after it settled. A new `quote_id` taken after that buys again.
- The session total is kept in whole micros, rounded to the nearest. It used to round down, and a cap such as 2.01 USD lost a micro.
- SDK fix: do not clear `paymentSigningStarted` at each find candidate (only reset signing URL).

Not on the hosted stream at vet402.com/mcp.