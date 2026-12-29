## 2026-12-29 `npx vet402 setup` と `wallet`: 財布・上限・AI アプリへの登録を1行で（C: 登録の CLI とつなぎ）

- **何を**: `packages/vet402/src/setup.ts`（流れ・錠・上限のファイル・起動の確かめ・`wallet` のつなぎ）と `setup-apps.ts`（アプリごとの登録）。`cli.ts` に `setup` と `wallet`。版は sdk 0.16.0・mcp-server 0.6.0・vet402 0.2.0 に上げた（package の中だけ。サイトの版の表示は公開の後）。まだ npm に出ていない。
- **なぜ**: 財布を持つ MCP を、設定ファイルを手で書かずに入れられるようにする（設計 S6・S9）。
- **影響**: 決済の道は、同じ台帳で同じ要求が重なった時の決まりだけを足した（`previous_payment_settled` で止まる。sdk の `callStart` と `spendLedgerCallStart`。試験は sdk と mcp-server の `test/overlap.test.mjs`）。残高が足りない買い物は署名の前に断る（`payer_insufficient_balance`。sdk の `checkBalance`、MCP の払う道具3つは常に読む。残高から、同じ財布の終わっていない支払いを引いて比べる。試験は両方の `test/balance.test.mjs`）。財布を作る・見せる・戻す部品（`wallet-cli.js`）と読む部品（`@vet402/sdk/wallet`）は、財布の命令の時だけ読み込む。viem を直接の依存に足した（vet402 は 2.58.10、mcp-server は 2.58.13 で、どちらも前から lock にあった版）。
- **登録の見分け**: 書いた項目を `~/.vet402/setup.json` に残し、それと完全に一致する項目だけを更新・削除する。手で変えた項目は触らず知らせる。
- **登録する項目の形**: `/bin/sh` から `~/.vet402/npx`（空・700）へ移って npx を起動する。元の場所は `VET402_START_DIR` で渡し、`audit_seller_code` の相対パスの起点に使う。人が打つ財布の命令は `cd ~ && npx -y vet402@latest wallet …` に統一。mcp-server の README・`docs/mcp-setup.md`・サイトの設定例も、家のフォルダへ移ってから npx を起動する形。
- **版を上げる時**: `setup-apps.ts` の `MCP_SERVER_VERSION`（mcp-server の版と同じかを試験が見る）。
- **公開の時**: 順番と理由は `docs/packages-npm-publish-order.md`。sdk → middleware → vet402（`--tag next`）→ mcp-server → vet402 の `latest` を付け替え。公開前の関門は `packages/vet402/scripts/check-release.mjs`、依存の固定は `scripts/npm-shrinkwrap.mjs`。shrinkwrap は公開の時に package-lock.json の版から作り、git には入れない。根の `.npmrc` の `ignore-scripts=true` は `npm run` から下へ伝わるので、公開は `--ignore-scripts=false` で打つ。
- **通しの確かめ**: `node packages/vet402/test/e2e/packed.mjs`。4つを公開の順に pack し、手元の置き場から入れて、導入から取り外しまでを流す。外への接続は止めて数える。
- **この枝を main に入れる時**: npm に4つとも出て、`vet402` の `latest` を付け替えた直後。package とサイトの版（sdk 0.16.0・middleware 0.5.4・vet402 0.2.0・mcp-server 0.6.0）が1本に入っている。先に入れると、サイトが npm に無い版を案内する。順は `docs/packages-npm-publish-order.md`。
- **頁の例の試験**: 頁が名指しする版（`packages/sdk`）で動かす（`tests/helpers/released-sdk.ts`）。サイト本体が使う `vendor/vet402-sdk-0.15.0.tgz` は変えていない。
