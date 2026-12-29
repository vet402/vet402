## 2026-12-29 `npx vet402 setup` と `wallet`: 財布・上限・AI アプリへの登録を1行で（C: 登録の CLI とつなぎ）

- **何を**: `packages/vet402/src/setup.ts`（流れ・錠・上限のファイル・起動の確かめ・`wallet` のつなぎ）と `setup-apps.ts`（アプリごとの登録）。`cli.ts` に `setup` と `wallet`。版は変えていない。まだ npm に出ていない。
- **なぜ**: 財布を持つ MCP を、設定ファイルを手で書かずに入れられるようにする（設計 S6・S9）。
- **影響**: 決済の道には触らない。財布を作る・見せる・戻す部品（`wallet-cli.js`）と読む部品（`@vet402/sdk/wallet`）は、財布の命令の時だけ読み込む。viem 2.58.10（sdk の lock と同じ版）を直接の依存に足した。
- **登録の見分け**: 書いた項目を `~/.vet402/setup.json` に残し、それと完全に一致する項目だけを更新・削除する。手で変えた項目は触らず知らせる。
- **版を上げる時**: `setup-apps.ts` の `MCP_SERVER_VERSION` と `VIEM_VERSION`（mcp-server の lock と同じかを試験が見る）。
- **公開の時**: `@vet402/sdk` の依存を `/wallet` の入る版（0.16.0 の予定）へ上げる。今の `^0.15.1` のまま出すと、公開済みの 0.15.x では `setup` が動かない。順番は sdk → mcp-server → vet402。
- **通しの確かめ**: `node packages/vet402/test/e2e/packed.mjs`。3つを pack し、手元の置き場から入れて、導入から取り外しまでを流す。外への接続は止めて数える。
