## 2027-01-02 Skip automatic rebuy of sample-id paths after 404 or 400

Catalog URLs whose path segment is a literal sample id (for example `test` or `example`, or brace or colon placeholder segments) were retried after HTTP 404 or 400, spending funds without counting as seller failure.

Automatic candidate selection now skips those URLs before signing when the latest purchase on that endpoint returned 400 or 404. Seller retest requests are unchanged. Endpoints that still return 200 on a sample path remain eligible. The batch summary reports `sampleIdRebuySkipped`.

verified: unit, Postgres
