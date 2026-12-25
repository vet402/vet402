## 2026-12-25 売り手 LP 導線

### 前の文→後の文（点検 中・低）

| # | 前 | 後 |
|---|----|-----|
| 中1 | `<title>` は `sellerLastBoughtAtWithOtherChains`、h1 は cache だけ | どちらも `sellerLastBoughtHeadline(detail, extra)` の同じ1件（title は日付だけ、h1 は日付とチェーン） |
| 中2 | settled なし h1 に `on Base` | `{host}: x402 purchase results` のみ |
| 中3 | Base の Latest attempt にチェーン無し | `Latest attempt on Base: …` |
| 中4 | skip the queue・週次の強い約束 | 指定の2文＋リンク文言（plan は `#pay` ではなく `?host=` 先頭） |
| 中5 | paused 箱が host 無しで0 | host 有無で1箱・4事実 |
| 中6 | host path の正規化試験欠落 | `seller_page_plan` + `/sellers/[host]` を復活 |
| 中7 | クリック回数未固定 | `onClick` は button 0 のみ、試験で 3 回（左1・中1・Enter 1、右は 0） |
| 中8 | sitemap lastmod 2026-12-16 | 2026-12-25 |
| 低1–3 | 停止段落が長い・`<a>`・改行 | 4事実と verdict を分離、`Link`、改行 |
| 低5 | 古い metadata コメント | last bought 統一の説明 |
| 低6 | 試験2・4が不足 | verdict/details/アンカー・paused 両方 |

### 試験（名前 → 出力1行）

- `tests/seller-lp-funnel.test.ts` 1–6 → `ℹ pass 6`
- `tests/sellers-views.test.ts`（shop / carbon-cashmere）→ バッチ内 pass
- `tests/site-events.test.ts` waitlist/seller_plan_click → `assert.equal(writes.length, 3)`
- `tests/seller-plan-page-status.test.ts` → `ℹ pass 10`
- 変異: `sellerLastBoughtHeadline` cache 早期 return → test 5 fail；`TrackedLink` button 未判定 → test 6 fail

### 確かめられなかった点

- `npm run dev` 実機ブラウザ（静的 HTML + headless shell で代替スクリーンショット）
- pg 付き試験群（手元 DB 未接続）

### What the plan covers 3項と origin/main

2項だけ `above` を `on this page` にした（フォームは covers より下のため）。ほかの字は origin/main のまま。3項の改行は origin/main の `plan/page.tsx`（252–269行相当）と一致（課金 API・表の値段は未変更）。
- Dataset JSON-LD の name と description も h1 と同じ最新の settled を使う（以前は最新の試行の日付）。dateModified は、頁に出る試行と購入のうち新しい方（見出しの購入日より古くならない）。
- `<title>` は日付だけ（長さの上限）。チェーンは h1 と description に書く。settled が無い頁の description は「on Base」と書かない。
- /sellers/plan の上の箱は手順の番号を書かない（4段の API 手順を details に畳んだので、見えているボタンの3段と番号が合わなくなった）。
