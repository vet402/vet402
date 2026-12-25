## 2026-12-26 exchange-label-b（1回目の直し）

交換で申し出た購入と、売り手の申し込みの購入を、記録頁と売り手頁で区別する。

- `SellerRetestRequest.requestedBy` に `"exchange"` を載せた（`SellerRetestRequestRow` は廃止）。
- 売り手の申し込みだけ: `seller-request-as-sent`・`request-as-sent`・売り手頁の申し込み節。L1 の並び・402 照合は交換も同じ。
- 交換節の日付は「Offered」、結果なしは offer の文言。
- 印は `raw_response_meta.sellerRequestId` から一覧を引く。DB 列は増やさない。盲検中は印なし。