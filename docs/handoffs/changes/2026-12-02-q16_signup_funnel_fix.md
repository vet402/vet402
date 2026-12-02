## 2026-12-02 q16: q06_signup_funnel 点検 FAIL 修正

- **点検票**: `q06_signup_funnel.review.md` の **S9 FAIL** のみ（Quickstart 導入文が「Both … need no account, no key」と書いたまま、直下の step 2 が `/signup` + `VET402_API_KEY` を要求していた）。
- **直し**: `src/app/docs/api/page.tsx` の Quickstart 先頭段落を、step 1 は鍵不要・step 2 は signup で無料鍵が必要と分けて記述。`tests/signup-funnel-q06.test.ts` に導入文の矛盾を検出するアサーションを追加。
- **変えたファイル**: `src/app/docs/api/page.tsx`、`tests/signup-funnel-q06.test.ts`、本申し送り。
- **試験**: `npx tsc --noEmit` exit 0、`env -u DATABASE_URL -u POSTGRES_URL npm test` 各段 fail 0、`npx tsx --test tests/signup-funnel-q06.test.ts` 6 pass / fail 0。
- **確かめられなかったこと**: `TEST_DATABASE_URL=postgres:///vouch_test npm run test:db` は未再実行（点検票どおり本差分は DB 試験追加なし）。
- **残り**: なし（点検票の FAIL 項目はすべて解消）。