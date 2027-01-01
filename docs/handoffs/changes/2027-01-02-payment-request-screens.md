## 2027-01-02 Two screens for payment requests, off

- `/request` creates a payment page with one wallet signature. `/inv/<id>/pay` pays it from a browser wallet. Both answer 404 unless `INVOICE_PAGES_ENABLED` is on.
- The pay screen keeps the signed payment in the browser before it is sent, reads the result with the same signature, and says "not paid" only when the server does.
- verified: unit, Postgres
