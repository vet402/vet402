## 2026-12-29 batch usage counts in decision_usage_daily

- **What**: POST /api/v1/check/batch verdicts increment `batch_count` per key, day and chain; the public monthly table adds a `batch_calls` column.
- **Why**: Keyed batch checks were billed but not visible next to single-check and presign counts.
- **Verify**: `tests/batch-count.pg.test.ts`, `tests/batch-count.test.ts`, `tests/decision-usage.test.ts`.- 売り手 402.com.tr の測り直しの申し込みを1行足した（Base・0.002 USDC・1回）。
