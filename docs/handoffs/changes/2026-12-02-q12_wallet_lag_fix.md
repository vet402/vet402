## 2026-12-02 財布索引の点検見出し

- **何を**: `docs/handoffs/changes/2026-12-02-q02_wallet_lag.md` の先頭を `## 2026-12-02 エージェント財布索引の約13日遅れ` にした（`c7e915ed`）。索引のコードは前回の3コミットのまま。
- **なぜ**: 点検（REVIEWED_HEAD `b42fbcc`）で `tests/handoff-changes-layout-1130.test.ts` が先頭行を `## YYYY-MM-DD` と照合し、`# q02_wallet_lag` だったため `npm test` が fail 1 だった。
- **影響**: 見出しの試験は通る。本番の `operatorBenchmark.lastScanAt` は変わらない。
- **試験**: `npx tsc --noEmit` exit 0。`env -u DATABASE_URL -u POSTGRES_URL npm test` exit 0（このファイルを置く前）。本体 pass 5869 / fail 0 / skip 275。sdk pass 2178、middleware pass 72、mcp pass 881、rwa pass 244、vet402 pass 33。いずれも fail 0。置いたあと `npx tsx --test tests/handoff-changes-layout-1130.test.ts` は pass 2 / fail 0。
- **直せなかったこと**: 2026-12-02 の公開 `GET /api/v1/accuracy` は `generatedAt` `2026-12-02T05:24:14.024Z` で、`operatorBenchmark.lastScanAt` は `2026-11-11T09:31:03.598Z`、`operatorBenchmark.knownGood.scanAgeDays` は newest 20、oldest 20。この枝は push しない。本番 DB と cron は触らない。デプロイ後に `scripts/catch-up-owner-index.sh` を応答の `caughtUp` が true になるまで回さないと、財布解決の鮮度は戻らない。`index-owners` の定時は 3 時間ごとで、1 回の持ち時間ではこの遅れを埋めない。

verified: unit
