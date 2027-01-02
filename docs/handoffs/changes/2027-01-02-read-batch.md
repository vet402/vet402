## 2027-01-02 Reads that start together on a record page share one request to the database

- The Neon HTTP driver sends one HTTP request per statement. Inside `withReadBatching` (`src/lib/db/read-batch.ts`), statements that start with SELECT or WITH and are awaited at the same time go out as one read-only transaction of up to 12 statements. A statement with a word for writing, locking, settings or sleeping is sent alone, as before, and so is everything outside `withReadBatching`.
- When the shared request fails or takes longer than 1.5 seconds, each statement is sent alone. An error in one read does not reach the others.
- On `/observatory/e/[id]`, the measurements, the changes, the purchases, the neighboring listings, the shop's window and the labels start together once the listing row is read. What happens when one of them fails is unchanged.
