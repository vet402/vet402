## 2026-12-29 Evidence pack: spent_units and latency_ms

`GET /api/v1/evidence/<purchase id>` now fills `ledger.spent_units` and `ledger.latency_ms` from the same row as the CSV export. A test compares every shared column. A latency that was never recorded stays null. (#708)
