## 2026-12-28 AI の入口（短い1枚・Accept での文字・404 と 400 の案内・robots）

### 何を
- `/index.md` に短い入口1枚（1,000 トークン以内）。`/AGENTS.md`・`/skill.md`・`/index.html.md` と、`Accept: text/markdown` のホームも同じ中身。文は `src/lib/front-door/entry.ts` の1か所。
- `/docs/<頁>.md`: HTML の頁と同じ部品の木から毎回作る（`src/app/docs/md/tree.ts`）。手書きの写しは無い。`/docs/api.md` は openapi から作った口の一覧、`/docs/sdk.md` は `safePay` の使い方（800 トークン以内）。記録が読めない時は 503・no-store。
- `Accept` に text/markdown を名指しした相手にだけ文字を返す（`src/proxy.ts`）。`*/*` とブラウザは今までどおり HTML。同じ URL に HTML もあるので、選ばれた文字は `private, no-store`。
- `/api/**` の 404 に `did_you_mean`（呼べる見本）と `start`。`path` は、単語でない区切り（鍵・アドレス・URL）を `{value}` に伏せる。転送はしない。
- check・decision・find の 400 に、引数の名前の間違いの案内（`expected`・`hint`・`example`）。値も、打たれた名前も写さない。
- 無い道: Accept に text/html が無い相手には短い文字の 404。無い道は常に 404 を返す。
- robots: 頼みで1回読む物（`*` と `ON_DEMAND_READERS`）に鍵なしの読む口を開け、一括の巡回（`BULK_CRAWLERS`。検索の索引を含む）には集計だけを開ける。名前の無い巡回は `*` に入るので、この口も読める。歯止めは IP ごとの毎分の枠。
- 無料の範囲の1文を `freeRangeSentence()` にし、llms.txt・check-a-seller・入口・SDK の頁で同じにした。
- URL を差し込む curl の例は単一引用符にそろえた。見本のコードは ALLOW の時だけ進む形にそろえた。

### なぜ
初めて来た AI の実測で、ホームは約 25,000 トークン、/docs/api は約 28 万トークン、推測した道は 6,300 トークンの HTML の 404 だった。

### 直す時
- docs に頁を足したら `DOCS_MD_PAGES`（paths.ts）と `src/app/docs/md/pages.ts` に1行ずつ。足し忘れは `tests/front-door-1228.test.ts` が落とす。
- 頁に新しいブラウザの部品（"use client"）を置いたら、`src/app/docs/md/tree.ts` の KNOWN か DROP に足す。無いと .md が 500 になる。
- openapi を変えたら `npm run listings:generate`（口の一覧も作り直す）。

### robots の名前の出典（2026-12-28 に読んだ）
developers.openai.com/api/docs/bots、support.claude.com/en/articles/8896518、docs.perplexity.ai/guides/bots、docs.mistral.ai/robots、developer.amazon.com/amazonbot、developers.facebook.com/docs/sharing/webmasters/web-crawlers、duckduckgo.com/duckduckgo-help-pages/results/duckassistbot、developers.google.com/search/docs/crawling-indexing/google-user-triggered-fetchers。Claude-Web・anthropic-ai・cohere-ai・CCBot・Bytespider・YouBot は今回は一次文書に当たっていない（前からの名前を残した）。

### 影響
- 本番の変数・DB の変更なし。ホームの見た目は変わらない（head の alternate と Link ヘッダだけ）。
- 確かめる所（push の後）: `curl -sL -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer x' https://vet402.com/nope` が 404。
