## 2026-12-30 網か出品の id を指定した確認で、別の網の購入を「合うべき条件」に出さない

- **何を**: `network`（別名・CAIP-2）か `endpoint` を指定した問いの `verified_terms`・最後の値段・受取先・次の一手を、その網の購入だけにした。別の網の配達は `other_network_delivery`（網・日付・記録の頁・文）に分ける。対象は check・check/batch・decision・check/presign・MCP check_x402_seller・記録の頁と .md。
- 聞かれた網の最後の配達が30日より古い時は、条件を null にして日付だけ言う（鮮度は別の網の配達の物なので）。最新の配達が聞かれた網の物なら、古くても今まで通り出す。
- クエリ付き URL の引き方（`pickListingForQueryUrl`）が網で絞っていなかったので、クエリの有無で答えが変わっていた。同じにした。
- presign: 網を指定したら、別の網の offer が合っても ALLOW にしない。指定が無くても、買った事のある網の offer はその網の条件と比べ、払ってよい offer の番号を先頭で言う。
- find: `pay_network`・`pay_asset` を指定した時、その網と資産で届いた行を先に並べる。行に `last_delivered_network`、`check.newest_delivery_network` を足した（有料の find の形は変えない）。
- **なぜ**: 1つの 402 が2つの網を出し、片方の出品の行にもう片方の網の購入が付いている。判定は別の網の配達も証拠に数える（規則 2026-12-25.1。変えていない）が、答えの層が網を当てずに最新の1件を条件として出していた。
- **影響**: 本番で、最新の配達が出品と別の網の出品は 1,434 件（2026-12-30）。判定（ALLOW・WARN・BLOCK）は変えない。指定の無い check の答えも変えない。

### 規則の版の案（まだ入れていない。オーナーの決定待ち）

旗 `VET402_NAMED_NETWORK_CAP=on` で動く。既定は切。入れる時は、旗を外して版 `2026-12-30.1` の行を `rules-version.ts` に足す。

> 2026-12-30.1: When you name a network and vet402 has no delivered purchase of that listing on it in the last 30 days, an ALLOW is given as WARN with the reason code network_not_delivered. listing_recommendation keeps the verdict on the record. BLOCK, NO RECORD and NOT CHECKED do not change. An answer that names no network does not change.

- 効くのは `network` を渡した問いだけ（出品の id だけの問い・記録の頁には効かない）。上がる変化は無い。
- 2026-12-30 に本番の公開の口で数えた、下がる出品: 64 件（ホスト 30）。候補 100 件の残りは BLOCK 33、WARN 3。
- 版を入れる時に一緒に要る物: `reason-codes.ts` と openapi への `network_not_delivered` の登録、`reason-text.ts` の文、規則の頁の文。
