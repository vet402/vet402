## 2026-12-29 Evidence pack: spent_units and latency_ms

`GET /api/v1/evidence/<purchase id>` now fills `ledger.spent_units` and `ledger.latency_ms` from the same row as the CSV export. A test compares every shared column. Values that were never recorded stay null. (#708)
