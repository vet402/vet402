## 2026-12-26 audit-screens-r4

- `VET402_SCREEN_AUDIT` を src から除去。`proxy.ts` は origin/main と同じ（レート制限を常に適用）。
- 台帳読み失敗は `PublicRecordsUnavailableError` に digest `VET402_RECORDS_UNREAD`。公開 `error.tsx` は `PublicRouteError` に統一し `error.digest` で条件2を出す。
- `requireErc8004MatchOk`: 集計の `status !== "ok"` は本番でも throw（404 は agent 不在のみ）。組み立て・DB 無しは従来どおり `PublicRecordsFailedPage`。
- `sellers/[host]` の `generateMetadata`: 主読み unread 時はホスト名だけの題。
- `scripts/check-pages-db-down.mjs`: TCP で DB 接続回数を数える。`prerender-manifest` の revalidate と合わせて読むページを機械判定。条件2・digest・rate503 を合格印に。
- 試験: `tests/audit-screens.test.ts`（digest・error 統一・erc-8004）、変異 1–5。

## 2026-12-26 audit-screens-r3

- `readRecord` / `readDecoration` / `recordsUnread` に公開台帳読みを一本化。主読み失敗は throw または条件2 UI。`/memo` は home-ledger のまま。