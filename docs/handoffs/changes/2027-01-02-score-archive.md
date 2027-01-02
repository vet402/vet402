## 2027-01-02 Forecast scores read one archive of observations

- `scripts/forecast/score.ts` reads station observations from `<root>/<station>/<start>_<end>_<first 16 hex chars of sha256>.json.gz` through `observeFromArchive`. `--dir` takes the absolute path of that root.
- A saved file that cannot be read counts as `answer_unreadable` for that day, apart from a day that is not saved yet. The other days are still scored.
- `scripts/forecast/archive-observations.ts` and its per-day files are gone. It had not run anywhere.
- A shop is its URL without the query, because the query names the city. Before, one shop counted as another shop in every city, so no day could be compared between two shops.

verified: unit
