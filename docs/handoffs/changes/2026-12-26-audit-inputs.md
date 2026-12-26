## 2026-12-26 audit-inputs r2

r2: 説明文は長さだけ切る（空白詰めなし）。402 host 比較にポート。除外表はファイル単位＋リクエスト本文別表。read-external-response の未使用 API を削除。grep 試験を差し替え・catalog モック は本物の Response。uptime-cron の health_ok 検出を修正。変異 6 本すべて KILL。

試験: audit-inputs-*.test.ts・observatory-catalog.test.ts（Response モック）・seller-well-known・l1-runner-characterization・tsc・変異スクリプト。pg: audit-inputs-notify/recover-deadline（vouch_inputs）。

verified: unit+e2e — env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/audit-inputs-*.test.ts tests/observatory-catalog.test.ts tests/seller-well-known.test.ts tests/l1-runner-characterization.test.ts && TEST_DATABASE_URL=postgres://localhost/vouch_inputs npx tsx --test --test-force-exit --test-concurrency=1 tests/audit-inputs-notify.pg.test.ts tests/audit-inputs-recover-deadline.pg.test.ts && npx tsc --noEmit && heavy_slot mutation script 6/6 KILL → pass