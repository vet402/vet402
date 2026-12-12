# @vet402/sdk

## 0.11.0

- Adds `findAndPay`. It reads the free `GET /api/v1/find` list for a job string or a source URL, then calls `safePay` on each row until an answer arrives. A row vet402 stops is not paid. The next row is tried only when this row was not signed, or the response shows the payment did not settle (a facilitator rejection with no transaction, or a 402 that names no transaction). A timeout, a dropped response, an unreadable body, an unexpected content type, or a settlement transaction stops the call as `paid_outcome_unknown` or `paid_delivered_unexpected`, with the nonce, the transaction and the response facts. The payment request is aborted when that wait is interrupted. The same URL and request are not signed twice, in one call or across calls (`signatureStore`, default in-memory).
- Adds `vet402BeforePaymentHook` for `x402Client.onBeforePaymentCreation` and `vet402OnPaymentRequested` for an MCP client. Both post the 402 to `/api/v1/check/presign` and use the same BLOCK, terms, unknown and unreadable choice as `vet402BeforePay`. `@x402/core` is an optional peer and is not imported.
