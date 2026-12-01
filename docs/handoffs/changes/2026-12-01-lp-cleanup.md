## 2026-12-01 トップ頁下部の整理（LP cleanup）

- **何を**: トップ頁の下段を「見出し + 1文 + ボタン／カード型リンク」に揃えた。ERC-8004 を独立セクションに分離。Use vet402 は 2 枚のカード。Pricing は `BILLING_PLANS` 由来の件数と「See pricing」ボタン。`HomeIndexedSellers` はホスト名羅列をやめ、件数 + `/sellers` 1 本に畳んだ。`HOME_MAIN_SECTION_MAX` を 5 に更新（2026-12-01 オーナー指示）。
- **なぜ**: 文中インラインリンクとホスト羅列で読みにくかった。行き先をはっきりさせる。
- **影響**: ホームから個別 `/sellers/{host}` への内部リンクは減る。索引は `sitemap-sellers.xml`・静的 `sitemap.ts` の `sellerIndexSitemapEntries`・`/sellers` 一覧が同じ `getIndexableSellerHostsCached` 源のまま。verified: `npx tsc --noEmit`, `env -u DATABASE_URL -u POSTGRES_URL npm test`（fail 0）, `npm run build`.