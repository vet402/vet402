## 2027-01-01 tx 逆引きは共有 payTo・価格の掲載で URL を言い切らない

`GET /api/v1/resolve?q=<tx>` は、索引した settlement と（これまでどおり）払い手・受取先・額・時刻を返す。`readSharedListingPayee` の戻りを `perListingSettlementReadable` に渡し、false のとき、`out.resource` は付けず、settlement の `resource_id` と `endpoint_id` は null にする。理由を `note` に 1 文で載せる。共有と分かった時は `SHARED_LISTING_TX_NOTE`、読み切れなかった時は `SHARED_LISTING_TX_UNKNOWN_NOTE`（売り手が重ねて掲載しているとは言わない）。

`endpoint_id` があり DB が取れる tx では、先に `x402_l1_purchases` をその tx と `endpoint_id` で見る。行があるときは vet402 自身の購入なので `resource` を残す。行が無いときだけ `readSharedListingPayee` を読む。共有でないときの応答は変えない。応答 JSON を変える口は resolve の route のみ（MCP は tx 形の resolve を持たない）。

| 手で当てた変異 | 落ちた試験 |
|---|---|
| 共有のとき `out.resource` を付けたままにする | resolve tx shared listing（pg）共有 |
| L1 購入でも URL 欄を落とす | resolve tx shared listing（pg）vet402 購入 |
| 読み切れなかった時も共有の文を載せる | resolve tx shared listing（pg）上限まで走査 |

verified: unit
