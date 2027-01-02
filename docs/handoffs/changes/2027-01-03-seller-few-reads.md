## 2027-01-03 The seller page reads each record once per request
- `generateMetadata`, the page and its sections share one read per host and request (`oncePerRequest` in `src/lib/sellers/cached.ts`). `unstable_cache` alone runs again for every caller in the same request.
- `startSellerPageReads` starts the sections' reads together with the plan status, inside `withReadBatching`. Each section still waits for its own read and handles its own failure.
- `readSellerDetail` starts the reads that do not depend on each other together. The SQL is the same.
