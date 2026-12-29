## 2026-12-29 `npx vet402 setup` と `wallet`: 財布・上限・AI アプリへの登録を1行で（C: 登録の CLI とつなぎ）

- **何を**: `packages/vet402/src/setup.ts`（流れ・錠・上限のファイル・起動の確かめ・`wallet` のつなぎ）と `setup-apps.ts`（アプリごとの登録）。`cli.ts` に `setup` と `wallet`。版は変えていない。まだ npm に出ていない。
- **なぜ**: 財布を持つ MCP を、設定ファイルを手で書かずに入れられるようにする（設計 S6・S9）。
- **影響**: 決済の道には触らない。財布を作る・読む部品は `loadWalletParts`（`@vet402/sdk/wallet` と `./wallet-cli.js`）から読む。部品が入るまで、この2つの命令は終了コード 3 で止まる。
- **登録の見分け**: 書いた項目を `~/.vet402/setup.json` に残し、それと完全に一致する項目だけを更新・削除する。手で変えた項目は触らず知らせる。
- **版を上げる時**: `setup-apps.ts` の `MCP_SERVER_VERSION` と `VIEM_VERSION`（mcp-server の lock と同じかを試験が見る）。
