## 2026-12-01 使われていない入口の直し（signup 日次枠・pricing→commitments）

- **何を**: (1) `/signup` を server `page.tsx` + client `SignupPageClient.tsx` に分け、`KEYLESS_DAILY_X402` が ON のときだけ WO-2 の日次無料枠（`KEYLESS_DAILY_FREE_LIMIT`=100・`signupKeylessDailyLine` / `signupKeylessDailySuccessFragment`）を登録画面と鍵発行後の説明に出す。(2) `/pricing` の `PricingPageDetails` に `/commitments` への1行リンク（料金と約束文書の関係）。(3) `/commitments` 索引頁を新設（現時点で aggregator-tier を列挙）。(4) `tests/entry-fixes-1201.test.ts` と signup を読んでいた既存試験のパスを `SignupPageClient.tsx` に合わせる。
- **なぜ**: 新規登録・料金から約束文書への導線が薄く、WO-2 の日次上限が signup に未記載だった。本番 `/commitments` は 404 だった。
- **影響**: `KEYLESS_DAILY_X402` が OFF のとき signup の日次文は従来どおり出ない（ pricing と同じ）。verified: `npx tsc --noEmit`, `env -u DATABASE_URL -u POSTGRES_URL npm test`（fail 0）