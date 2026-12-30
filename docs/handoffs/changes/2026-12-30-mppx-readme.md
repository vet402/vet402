## 2026-12-30 SDK README mppx integration

- **What**: `packages/sdk/README.md` に mppx + `checkVet402Resource` の節を追加（Seller CI の直後）。`test/mppx.test.mjs` と補助 5 ファイルが README の JavaScript ブロックを取り出してオフライン実行。devDependency に `mppx@0.24.3` のみ追加。
- **Why**: mppx 利用者向けに、402 の時点で vet402 を挟んでから署名するパターンを SDK README と試験で固定する。
- **Verify**: `cd packages/sdk && npm run build && node --test --test-concurrency=2 test/mppx.test.mjs`（`ℹ fail 0`）。`node test/mppx-mutations.mjs` が README の BLOCK 行除去を殺す。`npm pack --dry-run` に test と mppx が載らないこと。