## 2026-12-26 買い直し専用の L1 購入回（`?lane=own_chain`）

## What

- `/api/cron/l1-purchase?lane=own_chain` で **own_chain 枠の候補だけ**を買う専用回を追加した。普段の定時回（引数なし）は従来どおり。
- `runL1Batch({ onlyOwnChain: true })` を専用回だけが使う。主候補・レーン枠・refresh・census など他レーンの候補 SQL は打たない。
- 同じ `l1-purchase` lease、maxDuration 300、予約・ownChainGate・総額 5.04 USDC の制限は変更なし。
- 専用回で own_chain 候補の読みが失敗したとき `ownChainCandidatesReadFailed: true`（0 件と区別）。普段の回の要約形は変えない。

## Why

refresh が準備時間を食い、own_chain が 1 日 1 回だと 30 候補・購入 0 が続くため、普段の回と重ならない時刻に専用回だけ手で叩けるようにする（設計 A）。

## Files

- `src/app/api/cron/l1-purchase/route.ts` — `resolveL1PurchaseLane`、認可後に lane 検証、400 は lease 前
- `src/lib/observatory/l1-runner.ts` — `onlyOwnChain` 分岐（選び方のみ）
- `tests/l1-ownchain-turn.test.ts`, `tests/l1-ownchain-turn.pg.test.ts`
- `scripts/test-mutations-ownchain-turn.mjs`