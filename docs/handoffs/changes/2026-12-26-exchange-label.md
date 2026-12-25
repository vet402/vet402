# exchange-label（2026-12-26）

交換で申し出た購入と、売り手の申し込みの購入を、記録頁と売り手頁で区別する。

- `requestedBy` に `"exchange"` を型だけ足した（一覧の行はまだ無い）。
- 印は `raw_response_meta.sellerRequestId` から一覧を引く。DB 列は増やさない。
- 盲検中の購入には印を出さない（`publicPurchaseVisible` と同じ）。
- 判定・L1 の SQL は `requestedBy` を読まない（印は公開面だけ）。