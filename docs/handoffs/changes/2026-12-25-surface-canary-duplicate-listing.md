## 2026-12-25 surface-canary: 同じ URL・同じ network の掲載が2つあるとき台帳の数を比べない

- **きっかけ**: agents.aigora.org/x/user/posts で面のずれ計器が赤（GitHub Issue 598）。seller_well_known と seller_retest_request の2掲載が同じ resource・network を持ち、公開の数は正しいが台帳 export に endpoint_id が無く、両掲載に同じ行が付き数の比較だけが誤って赤だった。
- **直し**: `compare.ts` の数の比較（`countsComparable`）で、`ledgerPlacementAmbiguous` のとき skip し理由を `skipped` に残す。`ledger.ts` の `buildResourceNetworkEndpointCounts` / `ledgerPlacementAmbiguous` と `scripts/surface-consistency-canary.ts` が L0 export からフラグを足す。判定・理由コード・規則の版など行の割り当てを要さない比較は従来どおり。
- **標本**: `sample.ts` はもともと同じ resource_key|network の複数 endpoint を標本から外していた（今回の helper を共有）。
- **試験**: `tests/surface-consistency-canary.test.ts`（掲載2つで数 skip・判定食い違いは赤・掲載1つで数は赤・network が違えば比較）。