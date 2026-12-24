## 2026-12-25 売り手 LP 導線

- 売り手頁先頭: What the plan covers の事実を先に、無料測り直しと売り手枠を別 TrackedLink（`seller_page_free_remeasure` / `seller_page_plan`）。
- `/sellers/plan`: 節順を covers → 価格表 → pay → details(API) → free。`seller_plan` 予約フォームと Reserve a place を削除。paused は頁あたり1箱。
- h1 を全チェーンの last bought に `<title>` と揃える。Latest attempt はチェーン付き、Base だけは別行。
- 内部リンクを TrackedLink + `sellerPlanClickSource` の placement。TrackedLink に中クリック計測。
- 試験: `tests/seller-lp-funnel.test.ts`、既存 seller-plan / seo-audit / site-events を更新。