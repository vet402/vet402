## 2026-12-26 audit-screens-r3

- `readRecord` / `readDecoration` / `recordsUnread` に公開台帳読みを一本化。本番失敗は `PublicRecordsUnavailableError`（`VET402_SCREEN_AUDIT=1` と組み立て・DB 無しは soft fail）。`notFound()` は navigation エラーとして握りつぶさない。
- 公開 `page.tsx` 等を機械的移行。主読み失敗は `PublicRecordsFailedPage`（`DocRouteFallback`）。`/memo` は `origin/main` の `.catch(() => null)` のまま。
- `scripts/check-pages-db-down.mjs`: DB 落ちで 95 ルート（条件2・禁止語・404 回避）。`--db` + `createdb -T vouch_test vouch_screens` で条件2 が 0。本番検査時のみ `VET402_SCREEN_AUDIT` / `SKIP_CHAIN_READS`。
- `/erc-8004`: 画面監査時だけ `status !== "ok"` を条件2。生きた DB では従来どおり unavailable 文をページ内に表示。
- `proxy.ts`: 画面監査時に sellers/payee/agent/observatory 系のレート制限をスキップ。
- 試験: `tests/audit-screens.test.ts`（除外表・動き）、変異 1–4（`scripts/test-mutations-audit-screens.mjs`）。