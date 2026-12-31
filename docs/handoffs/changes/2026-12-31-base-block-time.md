## 2026-12-31 Base のブロック間隔（0.2 秒）に SDK の鎖の読みを合わせた

**何を**: `packages/sdk` の `chain-profile.ts`（Base・Base Sepolia の `blockSeconds` / `logBlocks`）と `pay-or-refuse.ts` の `DEFAULT_CHAIN_LOOKBACK_BLOCKS`・`CHAIN_LOGS_SPAN` を、0.2 秒ブロックに合わせた。Base と Base Sepolia の壁時計は、既定の遡りが 20,000 秒、`logBlocks` が 18,000 秒である。`DEFAULT_CHAIN_LOOKBACK_BLOCKS` は鎖共通のブロック数である。サーバー側の `block-clock.ts`・索引・`read_402.py` の説明は 2026-11〜12 に既に 0.2 秒前提になっていた。

**なぜ**: Base と Base Sepolia は 1 block が 0.2 秒である。`logBlocks = 90_000` は遡る上限（18,000 秒）で、1 回の `eth_getLogs` ではない。1 回の幅は両端を含めて 2,000 block である。`findSettlementTx` は新しい側から 2,000 ずつ読み、見つかったチャンクで止める。読めないときと 8 秒を超えたときは `unavailable` を返す。生産経路は取引番号を足さず `null` を返し、ジャーナルの `used` は維持する。`pay-or-refuse` も 1 本 2,000 で、請求時刻があるときはその時刻の 100 秒前から読む。時刻が無いときは 100,000 block（50 本）が上限である。チャンクが読めない、または 8 秒を超えたときは `chain_evidence_unavailable` を返し、空の記録としては扱わない。

**試験**: `packages/sdk/test/chain-profile-block-time.test.mjs`・`cross-network-guard.test.mjs`（G5）・全 SDK 試験。

**索引 cron（計算・本番は触っていない）**: Base は 1 日 ≈ 432,000 ブロック（86,400 s ÷ 0.2）。feedback indexer は 30 分ごとで平常 ≈ 9,000 ブロック進む。1 区切り 20,000 ブロックは run 単位の上限として計算した。この変更では索引の実装は見ていない。