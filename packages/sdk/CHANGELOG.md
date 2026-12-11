# @vet402/sdk

## 0.11.0

- Adds `findAndPay`. It reads the free `GET /api/v1/find` list for a job string or a source URL, then calls `safePay` on each row until an answer arrives. A row vet402 stops is not paid. A row that was paid and did not deliver stays on `undelivered` with its transaction and response, and the next row is tried. The same row is not paid twice. `maxUsd` (default 1) caps the total signed in the call. `maxCandidates` (default 2) caps how many rows are tried. `safePay`, `pay` and `payChecked` are unchanged.
