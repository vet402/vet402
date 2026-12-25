## 2026-12-26 交換で申し出た購入の印を記録頁と売り手頁に出す

交換で申し出た購入と、売り手の申し込みの購入を、記録頁と売り手頁で区別する。

- `SellerRetestRequest.requestedBy` に `"exchange"` を載せた（`SellerRetestRequestRow` は廃止）。
- 売り手の申し込みだけ: `seller-request-as-sent`・`request-as-sent`・売り手頁の申し込み節。L1 の並び・402 照合は交換も同じ。
- 交換節の日付は「Offered」、結果なしは offer の文言。
- 印は `raw_response_meta.sellerRequestId` から一覧を引く。DB 列は増やさない。盲検中は印なし。
- 印の読みは none（一覧に行の無い host・読まない）・ok・unavailable（読めなかった）の 3 つ。unavailable は購入の表の前に 1 文を出し、行ごとの印は出さない。
- 売り手頁は、結果を読めなくても依頼の行を一覧から出し、行に「読めなかった」と書く。失敗は作り置きに残さない。
- Legible Check の Celo の 2 件（各 0.02 USDC・2026-12-26 オーナー承認）を交換の行として登録した。
