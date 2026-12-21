## 2026-12-21 売り手ページの上の行からバッジの節へ飛ぶリンクを足す（ファネル週次ループの実験）

- 何を: `/sellers/<host>`（Base の出品がある頁だけ）の先頭、「Is this your listing? …」の下に、同じ頁の `#badge` へ飛ぶ「Copy the record badge for your docs」を足した。`SellerPlanLine` の `badge`。バッジの節を描かない頁（Base 以外だけの売り手・/x402/sellers）には出さない。
- なぜ: 12/15〜12/20 の `seller_page_view` 62 に対し、この頁の `snippet_copy` は 0。コピーできるバッジは頁の下のほうにしかない。
- 確かめ: tests/seller-plan-waitlist.test.ts。
- 影響: リンク1本だけ。判定は FUNNEL_LOOP の r2 で7日後。効かなければ revert する（Takeshi_Automation `state/vet402_funnel.json` の 20261221-seller-badge-link）。
