## 2027-01-02 Local forecast scoring against archived observations

- `src/lib/forecast/` holds deterministic purchase parsing, receipt anchors, observation loading, and score aggregation. `scripts/forecast/archive-observations.ts` and `scripts/forecast/score.ts` are thin CLIs with no UI or MCP imports.
- Purchases use UTC day D plus two for the shop date, archived api.weather.gov pages for answers, and before_start only when every receipt fingerprint is anchored before the window starts.