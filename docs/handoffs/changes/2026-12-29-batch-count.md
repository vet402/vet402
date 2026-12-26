## 2026-12-29 batch usage counts in decision_usage_daily

- **What**: POST /api/v1/check/batch verdicts increment `batch_count` per key, day and chain; the public monthly table adds a `batch_calls` column.
- **Why**: Keyed batch checks were billed but not visible next to single-check and presign counts.
- **Verify**: `tests/batch-count.pg.test.ts`, `tests/batch-count.test.ts`, `tests/decision-usage.test.ts`.