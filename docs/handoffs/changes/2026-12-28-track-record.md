## 2026-12-28 前の購入の結果が次の購入をどれだけ当てたか（/track-record）

- **何を**: /track-record・/track-record.md・GET /api/v1/track-record。同じ URL・method・支払いチェーンの settled の購入を時刻順に並べ、直前の結果（届いた・届かなかった・無し）ごとに次の結果を数える。直近 60 日。直前の購入は窓の外まで遡る。URL ごと・売り手のホストごとに 1 票の率と、外れた購入の全件（記録の頁へのリンクつき）も出す。
- **定義**: delivery.ts の deliveredPredicate・settledResultUnseenPredicate・inconclusiveSettledPredicate と、publicPurchaseVisible・notDeliveryLedgerPurchaseSql（state の L1 と同じ母集団）。届かなかった分は 4xx・結果を見ていない・その他に分けて出し、率の分母からは外さない。
- **なぜ**: AI が「前回届いた売り手は次も届くか」を、件数と期間つきで引用できるようにする。ALLOW の成績とは呼ばない（当時の判定を計算し直していない）。
- **影響**: 読み取りだけ。/api/v1/v4/delivery-hit-rate-yardstick は物差しの事前登録の文書で、件数を出さないので別物。頁と .md は 5 分の Data Cache、1 時間を超えた写しは使わない。DB が読めない時は数字を出さない。
