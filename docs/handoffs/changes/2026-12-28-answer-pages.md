## 2026-12-28 表とコードの載る記事3本（/blog/<slug>・.md）

何を:

- `/blog/how-to-check-an-x402-api-before-paying`（払う前の確かめ方）、`/blog/x402-paid-but-no-response`（払ったのに返事が無い時）、`/blog/which-x402-apis-actually-work`（払った結果の数）。どれも `/blog/<slug>.md` がある（`next.config.ts` の rewrites → `src/app/blog/md/[slug]/route.ts`）。
- 一覧・検索・構造化データの欄は `src/lib/answers/posts.ts`、本文は `before-paying.ts`・`paid-no-response.ts`・`which-work.ts`。HTML（`src/components/blog/AnswerBody.tsx`）と `.md`（`markdown.ts`）は同じ配列から描く。`getAllPosts()` に入るので、/blog の一覧・RSS・sitemap・OG 画像・`llms-full.txt` は既存の記事と同じ道で出る。
- 「返事が無い時」の署名の確かめは、/errors と同じ `AUTHORIZATION_CHECK`（`src/lib/x402-errors/commands.ts`）をそのまま出す。直す時は 1 か所でよい。
- 「どの API が動くか」の数字は、頁を開くたびに `getTrackRecordCached`（/track-record と同じ読み）から組む。説明文（meta description）の率も同じ。読めない時は測った数字を 1 つも出さず、`.md` は `no-store` で返す。題・一覧・RSS・OG 画像には数字を書かない。
- `/x402/agent-payment-safety` は変えていない（別の問いに答える頁）。

公開の日にすること:

1. 見本の値を取り直す。日付つきの見本は `src/lib/answers/samples.ts` の 1 ファイルだけにある。
   1. その日に `ALLOW` の売り手の URL を 1 つ選ぶ。`GET https://vet402.com/api/v1/check?url=<URL>&method=<METHOD>` の答えで、`recommendation` が `ALLOW`、`evidence_age` の最後の配達から日が浅い物。Base の USDC で、値段が小さい物。今の見本（最後の配達が 2026-11-28）は 2026-12-28 18:01 UTC に 30 日を過ぎ、`WARN`（`l1_stale`）に変わる。
   2. 頁の台本を保存して動かす（払わない・署名しない）: `curl -sL <手元か確認用の頁>/blog/how-to-check-an-x402-api-before-paying.md` の python の囲みを `before_pay.py` に写し、`python3 before_pay.py <URL> <METHOD> 0.01`。出た `PASS <payTo> <価格> USDC` を写す。
   3. `SELLER_SAMPLE` の `checkedAt`（実際に動かした UTC の時刻）・`url`・`method`・`capUsd`・`deliveredOn`・`payTo`・`priceUsd` を書き換える。`AFTER_PAY_SAMPLE` は、頁の after-pay の 1 行をもう一度動かし、`do`・`moved`・額が同じなら `checkedAt` だけを直す。
   4. `npx tsx --test tests/answer-pages.test.ts tests/claims-registry.test.ts`。
2. `posts.ts` の `PUBLISHED` を公開の日にする。`npx tsx scripts/sitemap-lastmod.ts` を commit の後に回す。

なぜ:

- /errors は「エラー文を持っている人」の入口。こちらは「払う前に確かめたい」「払ったのに返事が無い」「どれが動くのか」と聞く人と AI の入口で、答えを最初の段落に置く。

影響:

- 新しい API・スキーマの変更・本番への書き込み・決済の道の変更は無い。`tests/claims-registry.test.ts` の走査に本文の 4 ファイルを足した。
