## 2027-01-01 Decision log payment (Celo transaction hash)

- **What**: POST `/api/v1/decision-log/payment` lets a key with Celo decision log consent attach a reported Celo transaction hash to the matching `decision_log_entries` row (`src/lib/decision-log/payment.ts`, route under `src/app/api/v1/decision-log/payment/`). Matching uses catalog accepts and on chain read before writing `tx_hash` only.
- **Docs**: OpenAPI path and API reference entry. Not added to `openapi-core.json` or `llms.txt`.
- **Tests**: `tests/decision-log-payment.test.ts`, `tests/decision-log-payment.pg.test.ts`.