## 2027-01-03 The check and the home page send their reads together
- `GET /api/v1/check` and the cached parts of `/` run inside `withReadBatching`, the same helper the record page uses. Answers are the same. `tests/check-read-batch.pg.test.ts` compares every kind of listing.
- A request to the check that carries a payment header keeps one request per statement.
