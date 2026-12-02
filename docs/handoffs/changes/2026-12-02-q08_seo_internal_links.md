## 2026-12-02 売り手頁への内部リンク経路（q08）

- **何を**: LP cleanup でホームから消える indexable ホストのインライン 8 本を、`/sellers` 冒頭の indexable 羅列を 12→20 に増やして補う。予算は `src/lib/sellers/seller-index.ts` の `HOME_INDEXED_SELLERS_INLINE_LINKS`・`SELLERS_INDEX_INDEXABLE_INLINE_LINKS`。`tests/seo-seller-internal-links-1202.test.ts` で固定。
- **なぜ**: ホームのホスト名羅列を畳んでも、クローラが `/sellers/{host}` にたどれる follow 入口が `/sellers` 側で減らないようにする。sitemap（`sitemap-sellers.xml`・`sitemap.ts`）は従来どおり `getIndexableSellerHostsCached` 全件。
- **影響**: トップ頁（`src/app/page.tsx`・`HomeIndexedSellers`）はこのブランチでは未変更（lp-cleanup 側）。`/sellers` 第 1 頁の表は従来どおり最大 20 行・indexable 行のみ follow。verified: `npx tsc --noEmit`, `env -u DATABASE_URL -u POSTGRES_URL npm test`（fail 0）。