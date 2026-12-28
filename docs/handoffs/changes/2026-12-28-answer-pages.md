## 2026-12-28 表とコードの載る記事3本（/blog/<slug>・.md）

何を:

- `/blog/how-to-check-an-x402-api-before-paying`（払う前の確かめ方）、`/blog/x402-paid-but-no-response`（払ったのに返事が無い時）、`/blog/which-x402-apis-actually-work`（払った結果の数）。どれも `/blog/<slug>.md` がある（`next.config.ts` の rewrites → `src/app/blog/md/[slug]/route.ts`）。
- 一覧・検索・構造化データの欄は `src/lib/answers/posts.ts`、本文は `before-paying.ts`・`paid-no-response.ts`・`which-work.ts`。HTML（`src/components/blog/AnswerBody.tsx`）と `.md`（`markdown.ts`）は同じ配列から描く。`getAllPosts()` に入るので、/blog の一覧・RSS・sitemap・OG 画像・`llms-full.txt` は既存の記事と同じ道で出る。
- 「返事が無い時」の署名の確かめは、/errors と同じ `AUTHORIZATION_CHECK`（`src/lib/x402-errors/commands.ts`）をそのまま出す。直す時は 1 か所でよい。
- 「どの API が動くか」の数字は、頁を開くたびに `getTrackRecordCached`（/track-record と同じ読み）から組む。説明文（meta description）の率も同じ。読めない時は測った数字を 1 つも出さず、`.md` は `no-store` で返す。題・一覧・RSS・OG 画像には数字を書かない。
- `/x402/agent-payment-safety` は変えていない（別の問いに答える頁）。

公開の日にすること:

1. `VET402_API_KEY=<鍵> npx tsx scripts/answers-refresh.ts`。払わない・署名しない。
   - 頁の台本（`before_pay.py`）をそのまま動かし、`PASS` が出た最初の売り手で `src/lib/answers/samples.ts` の `SELLER_SAMPLE` を書き換える。候補は api.exa.ai/search、次に台本の中の控え。別の売り手にする時は後ろに `<URL> <METHOD> <上限USD>` を付ける（例: `https://api.exa.ai/search POST 0.01`）。
   - `deliveredOn` は答えの `evidence_age.last_delivered_at` の日付。30 日に達するまで 24 時間を切った売り手は、指定した時だけ使う。
   - 頁の after-pay の 1 行も動かし、`do`・`moved`・額が見本と同じかを確かめる。`AFTER_PAY_SAMPLE` は書き換えない。違えば何も書かずに止まる。
   - `posts.ts` の `PUBLISHED` を今日の UTC の日付にする。別の日なら `--published YYYY-MM-DD`。UTC の日付は日本時間の 9 時に変わる。JST の日付を入れると RSS の pubDate が先の時刻になる。
   - `--dry` は書かずに前後だけを出す。鍵を付けないと、鍵なしの回数に数えられる。
2. `npx tsx --test tests/answer-pages.test.ts tests/claims-registry.test.ts`、commit。
3. commit の後に `npx tsx scripts/sitemap-lastmod.ts`。差分が出たら、もう 1 つ commit する。

文字の版の入口: `.md` のある記事の住所は `ANSWER_PATHS`（`posts.ts`）。`src/lib/front-door/paths.ts` がこれを読み、`.md` を 404 にせず、道具で頁の URL を読んだ時も同じ文字を返す。

なぜ:

- /errors は「エラー文を持っている人」の入口。こちらは「払う前に確かめたい」「払ったのに返事が無い」「どれが動くのか」と聞く人と AI の入口で、答えを最初の段落に置く。

影響:

- 新しい API・スキーマの変更・本番への書き込み・決済の道の変更は無い。`tests/claims-registry.test.ts` の走査に本文の 4 ファイルを足した。
