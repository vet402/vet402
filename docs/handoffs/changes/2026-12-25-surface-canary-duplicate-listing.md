## 2026-12-25 surface-canary: 台帳 export に endpoint_id を足し、Issue 598 の赤を直す

- **きっかけ**: agents.aigora.org/x/user/posts で面のずれ計器が赤（GitHub Issue 598）。seller_well_known と seller_retest_request の2掲載が同じ resource・network を持ち、公開の数は正しいが台帳 export に endpoint_id が無く、両掲載に同じ行が付き数の比較だけが誤って赤だった。
- **前回の直し（skip）が本番の赤を消さなかった理由**: L0 export には well_known（9d55a7ec…）の行だけがあり、retest 掲載（15cba560…）は L0 に載らないので、endpoint 単位の数は実際には 1 と 0。skip は推測のまま両掲載に台帳行を重ねた誤比較を止めたが、列が無い限り根本は残る。
- **直し**: GET `/api/v1/observatory/export.csv` の**最後の列**に `endpoint_id`（購入の `x402_l1_purchases.endpoint_id`・記録頁 `/observatory/e/<id>` と同じ）を足す。`ledger.ts` は列が在ればその id だけで行を付け、`ledgerPlacementAmbiguous` / `buildResourceNetworkEndpointCounts` は外す。列が無い古い CSV は resource_key・network の推測のまま。
- **試験**: `tests/surface-consistency-canary.test.ts`（同 URL・同 network の掲載2つ＋endpoint_id・列無し・判定食い違い）、`tests/export-request-body.pg.test.ts`（末尾列が DB の endpoint と一致）。