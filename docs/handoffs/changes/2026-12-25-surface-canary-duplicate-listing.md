## 2026-12-25 Surface canary: duplicate listings on the same URL and network

### きっかけ

Issue #598（`agents.aigora.org/x/user/posts`）: L0 に載っている掲載は `9d55a7ec` だけなのに、同じ `resource_key` と `eip155:42220` で別 id（`15cba560`・seller re-test）の `settle_failed` 行も台帳にあり、export の既定 21 列には `endpoint_id` が無い。計器は両方の行を 1 掲載に数え、`n_attempts_vs_ledger` が赤になっていた（公開の判定・/purchases は正しい）。

### 直し

- 公開の台帳 export の既定 21 列は変えない（frozen 21 columns の約束どおり）。
- `GET /api/v1/observatory/export.csv?include=endpoint_id` のときだけ末尾に `endpoint_id`（`x402_l1_purchases.endpoint_id`）を足す。`erc8004_agent`・`async_result` と同じく include は 1 つだけ。
- 面のずれ計器（`scripts/surface-consistency-canary.ts`）だけ台帳を `?include=endpoint_id` で読む。`src/lib/surface-canary/ledger.ts` は CSV ヘッダで列の有無を決め、列があれば endpoint 単位で行を付ける。列が無い古い CDN 写しは従来どおり resource_key と network から推測。
- 月次凍結・evidence pack・research dataset・bundle には `endpoint_id` 列を足さない。

### 試験

- `tests/surface-consistency-canary.test.ts`: 本番形（9d55a7ec / 15cba560）、2 掲載・同一 network、列なし CSV、空 id、mutation で id 分岐が必要なことを確認。
- `tests/endpoint-id-export-csv.test.ts`: 既定 21 列・include で 22 列・308 で include 保持・pg で DB の endpoint_id と一致。