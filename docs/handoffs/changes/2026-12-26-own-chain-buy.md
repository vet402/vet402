## 2026-12-26 own_chain: Base の掲載を Base で買い直す枠

### 概要
別チェーンでは届いているが Base ではまだ買っていない Base 掲載向けに、`refresh` と同型の `own_chain` 枠を追加した。通算 $5.04・1 件 $0.25・1 回 30 件・1 ホスト 5 件。

### 触ったファイル
- `src/lib/observatory/l1-own-chain.ts`（新規・定数と関門）
- `src/lib/observatory/l1-runner.ts`（候補 SQL・runL1Batch・reserveSpend 拡張・Base 固定の preferNetworks + pinnedNetwork）
- `.env.example`（`L1_OWN_CHAIN_REBUY`）
- `src/app/observatory/methodology/page.tsx`（購入の選び方の節に 1 段落）
- `tests/l1-own-chain*.ts`

### Base でだけ払う保証
`pinnedNetwork` + `precheckPurchaseAccept` の `pinned_network_not_selected` に加え、own_chain 候補では `preferNetworks = [eip155:8453]` を渡し、レーン向けの「Base に落とし直す」再試行を無効にした。

### reserveSpend
任意引数 `dupNetworkWindowDays` / `dupNetwork` / `dupEmptyNetworkDays` と `ownChainLifetimeCapUnits`。未指定時は従来 SQL と同じ（`tests/l1-own-chain-reserve-spend.test.ts`）。
### 重なった実行
`x402_l1_spend_pool_daily` の固定日 2026-12-26 に、通算の行（`own_chain`）と掲載ごとの行（`own_chain:<id>`）を持つ。掲載の行を取れた文だけが通算を数え、両方取れた文だけが予約する。表は増やしていない。
予約の行を書けなかった文は `own_chain_rollback:<scope>` で自分から失敗し、通算・掲載・unproven・over_dime の数の行を全部巻き戻す。
