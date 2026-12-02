## 2026-12-02 Keeta observatory ingest

## Solana の購入が DB に入る経路（調査結果）

| 段 | ファイル | 行（およそ） | 役割 |
|---|---|---|---|
| 定時 | `vercel.json` | 161 | `/api/cron/l1-purchase` をスケジュール |
| HTTP | `src/app/api/cron/l1-purchase/route.ts` | 40 | `runL1Batch()` を起動 |
| 購入 | `src/lib/observatory/l1-runner.ts` | 6011 付近 | `x402_l1_purchases` へ INSERT |
| 公開 | `src/lib/observatory/ledger-export.ts` | 全体 | export.csv / 月次凍結の行 |
| 配信 | `src/app/api/v1/observatory/export.csv/route.ts` | — | `readLedgerExportRows` を CSV 化 |

Solana は `OBSERVATORY_SOLANA_L1_ENABLED` が有効なとき上記 cron 経路のみ（Robinhood EVM のような外部 JSON 取り込みは無い）。

## Keeta の変更

- `src/lib/observatory/keeta-lane-ingest.ts` — vet402-solana の `vet402-remeasure` JSON を `x402_l1_purchases` へ写す（`vet402_keeta_lane` ソース、冪等）。
- `scripts/ingest-keeta-lane.ts` — 既定 dry-run、`--execute` で書き込み。
- `tests/fixtures/keeta-lane/keeta-*.json` — 9 日分 133 件（vet402-solana 実測の写し）。

試験購入の公開上の印: export の既存列 `settlement_source` = `vet402_lane_record`（`lateSettlement.matchedBy = keeta_lane_public_record`）。`l1.settledLateLinked`（`vet402_index`）には数えない。vet402-solana の注記は `raw_response_meta.remeasureNotOrganicDemand` と `remeasureNote` に残す（export 列は増やしていない）。`settled` でない行のブロック hash は `tx_hash` に載せず `raw_response_meta.unlinkedBlockHash` のみ。

## 本番で流すコマンド（オーナー承認後）

```bash
VET402_KEETA_REMEASURE_DIR=~/vet402-solana/results/remeasure DATABASE_URL='…' npx tsx scripts/ingest-keeta-lane.ts --execute
```

## 試験（この worktree で実施した想定）

```bash
npx tsc --noEmit
env -u DATABASE_URL -u POSTGRES_URL npm test
TEST_DATABASE_URL=postgres:///vouch_test npx tsx --test --test-force-exit --test-concurrency=1 tests/keeta-lane-ingest.pg.test.ts
```

## 2026-12-02 独立審査 Important 2件（review_keeta_b）

- `settlement_source` に `vet402_lane_record` を追加（`keeta_lane_public_record` のみ）。EVM レーン（Robinhood）は公開どおり `vet402_index` のまま。
- 未確定行（12/02 whale/alerts）はブロック hash を `raw_response_meta.unlinkedBlockHash` のみ、`tx_hash` と `seller_claim` にしない。
- 試験: Keeta pg 6 pass、全 `npm test` fail 0、`npx tsc --noEmit` exit 0。本番に Keeta 行が無い限り公開数は変わらない（試験 DB で ingest して確認）。