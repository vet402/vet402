## 2026-12-03 r02b 点検不合格の塞ぎ（rebase・試験・planner 整理）

- **何を**: `origin/main` に rebase（#356 の約束頁 `schedulerOn` 分岐を統合）。二重の `planTierAggPurchases` を削除し、購入候補は `l1-runner` の SQL + `tierAggGate` のみ。`tests/l1-tier-agg-lane.pg.test.ts` で旗 OFF の `runL1Batch` deepEqual、旗 ON で日次上限・周期・1回価格・topN・共有日次・停止の 6 関門を本番経路で検証。`aggregator-tier-status-1203.test.ts` は Active を旗 ON 時のみに。
- **なぜ**: `output/1202/prs/r02b.review.md` の FAIL（rebase・deepEqual・旗 ON が planner 単体のみ）。
- **影響**: 公開英文・既定の L1 挙動は変えない。pg 試験は `TEST_DATABASE_URL=postgres:///vouch_test` で単体ファイル実行。