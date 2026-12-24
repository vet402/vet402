## 2026-12-25 — S3 find_and_pay MCP tool

Adds the local stdio tool `find_and_pay` (`quoteFindAndBuy` / `buyFindAndBuy` from `@vet402/sdk` 0.14.0).

- Quotes persist under `~/.vet402/spend/quotes/` (same spend directory as the ledger).
- Buy refuses when the spend ledger is unavailable. Quote still probes sellers without signing when the spend directory is off; the quote is not saved and has no `quote_id`.
- Session spend uses the same in-process cap as `safe_pay` via `mcpSessionSpendBridge` → `tryReserveSessionSpend`.
- SDK fix: do not clear `paymentSigningStarted` at each find candidate (only reset signing URL).

Not on the hosted stream at vet402.com/mcp.