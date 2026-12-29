## 2026-12-29 財布を読む部品と MCP の wallet_status（S6・S9 の A）

- **何を**: `@vet402/sdk/wallet`（`readWalletKeyFile`・`readWalletStatus`・`formatWalletStatus`・`walletPaths`）と、手元の MCP の12本目の道具 `wallet_status`、鍵ファイルで払う env `VET402_WALLET_FILE`。
- **決済の道**: 署名者の作り方だけを `packages/mcp-server/src/payer.ts` の `resolveEvmPayer` へ移した。上限・台帳・予約の順は変えていない。`VET402_WALLET_FILE` が無い時は、前と同じ条件で `VOUCH_PAYER_PRIVATE_KEY` だけを見る。鍵ファイルが使えない時に env の鍵へ落ちない。
- **数字**: 数える行と上限の丸めは、支払いの道と同じ関数（`ledgerRowsToSpendRecords`・`usdCapToMicros`・`loadSpendRulesFile`）。本物の台帳に予約して、`can_spend` ちょうどが通り、1マイクロ上が拒まれる事を乱数で確かめる試験がある。
- **残り**: /docs/api の道具の一覧（`src/components/docs/local-mcp-tools.tsx`）に `wallet_status` は無い。公開に合わせてサイト側で足し、`tests/local-mcp-tools-doc.test.ts` が `registerTool` も数えるようにする。
