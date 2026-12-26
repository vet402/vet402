## 2026-12-26 audit-screens-r2

- `readPublicRecords` / `readPublicRecordsRevalidated` / `readPublicRecordsOrThrow` と `RecordsUnreadNotice` に統一。`logServerErrorSafe`、ルート `app/error.tsx`（条件2）、`DocErrorPanel` の台帳失敗モード。
- `/agent`・`/payee`・`/decisions`・`/sellers/fix-first`・`/ja`・`/x402` ほか: 読めないとき「未登録」「0件」に見せず条件2。装飾の indexable 読みは除外表のまま。
- 文9・10: `ASYNC_202_FINAL_FAILED_COUNTING_NOTE` を r2 固定文に。PasteCheck 503 は `Try again shortly.`（条件2文は使わない）。
- `briefs/audit-screens.design.md` 削除。試験: `tests/audit-screens.test.ts`（HTML・catch・再検証 throw）、変異 1〜8。paste: `tests/home-paste-check-u1.test.ts` の 503 期待を戻した。