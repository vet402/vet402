## 2027-01-01 The mandate example and its tests no longer expire

- **What**: The example body for `POST /api/v1/mandate/verify` and the mandate test fixtures had `expires_at` 2027-01-01. Both now use 2099-01-01, and the example is signed again with the same published test key.
- **Impact**: The documented answer `mandate_signature_invalid` matches the example again. No route, limit or verdict changes.
- **Also**: `tests/after-pay-wallet.pg.test.ts` placed several rows at the same time during the first hour of a month, so their order was undefined. It now spaces the rows inside the time that has passed.
