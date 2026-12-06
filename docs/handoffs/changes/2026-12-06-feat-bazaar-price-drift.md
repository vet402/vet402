## 2026-12-06 Bazaar の掲載価格と 402 の価格のずれの公開頁・売り手頁の測り直しの記録

**何を**: `/x402/bazaar-price-drift`（と数字の JSON `/x402/bazaar-price-drift.json`）を足した。active な cdp_bazaar の掲載（価格あり）ごとに最新の L0 を読み、raw_response_meta の declared と offered の額を直接比べて、同じ・高い・安い・資産か網が違う・402 が無い、を数える（payTo 別の上位 10 と、直近 8 週の数字つき）。Dataset JSON-LD・sitemap・llms.txt・/x402/statistics からのリンク。売り手頁には、seller-retest-requests.ts の売り手の申し込み（requestedBy が "vet402" の 1 回は出さない）を日付・URL・購入の結果と記録頁へのリンクで出す。バッジは既存の SellerHostBadgeSection（全 host に出ている）をそのまま使い、作り足していない。

**なぜ**: 他に無い一次データとして引用と被リンクを取るため。L0 の fail_reason は使わない（価格の判定規則が「掲載以下は一致」に変わっても、この頁の数字の意味が変わらないように）。

**影響**: seller-retest-requests.ts は x402-payer.ts を import しなくなった（同じ値の定数を置いた。売り手頁は支払いのコードを読まない規則のため）。限界: l0-probe.ts は一致した時に declared / offered を残さないので、額を残さずに通った 402 は「同じ」に数える。規則の変更で安い 402 を額を残さずに通すようになると、その分は「安い」から「同じ」に移る。防ぐには l0-probe.ts が一致の時も額を残す（この変更の範囲外）。
