## 2026-12-26 audit-screens

- 公開頁の台帳読みを `readPublicRecords` / `readPublicLedger` と `RecordsUnreadNotice` に寄せ、読めないときに 0 件・空表に見えないようにした（条件 2 の固定文）。
- `/approve/<id>` は DB 無し・読めないとき 404 にせず、本当に無い id だけ 404。
- PasteCheck の form に `GET /check?url=`。MCP `fitBudget` から `reason_codes` を落とさない。OG 禁止語はホスト名を除いて判定。
- async 202 final failed の公開文を `delivery.ts` / `fix-modes.ts` と揃えた（文 9・10）。
- 関門: `tests/audit-screens.test.ts`（公開 page の catch パターン除外表・固定文・PasteCheck・OG・MCP 予算）。変異: `scripts/test-mutations-audit-screens.mjs` 1〜5。