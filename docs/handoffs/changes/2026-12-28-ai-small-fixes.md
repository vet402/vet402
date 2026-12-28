## 2026-12-28 初めて使う AI がつまずく所を直す（check の案内の文・/find の確かめる URL・find の allowed）

- **check と decision の答え**: `call_with.note` と `watch.hint` の文だけを短くした（`src/lib/api/check-answer-notes.ts`）。欄の名前・型・並びとほかの値は同じ。通るのは無料の `GET /api/v1/check` と `GET /api/v1/decision?url=` だけで、有料の check・presign・batch・MCP・find の文は前のまま。
- **目標の 8,000 字に届いていない**: 組み直した Exa の答えで 9,997 → 9,390 字。残りの大きい欄（`reasons`・`l1_purchases`・`watch` の中身・`summary`）は openapi・MCP の schema・画面・試験のどれかが読むので消していない。消さずに届かせるなら、短い形を選ぶ引数を足す。欄を約 20 に絞ると 4,561 字、`l1_purchases`・`watch`・`api_key` だけを外すと 7,377 字。
- **/find/<言葉>**: method が分かり、網を知っていて、住所を出せる行に `Check before you pay: https://vet402.com/api/v1/check?url=…&method=…&network=…` を足した。その行は 1 件 5 行。住所の `'` は `%27` にする。
- **GET /api/v1/find の 400 の `allowed`**: いつも、読む名前の全部を言う。元は `freeFindQueryKeys`（`src/lib/find/find-discovery-query.ts`）の 1 つで、断る条件・route の先の 400・`param-hint.ts` も同じ物を読む。`network` は find が読まない名前なので入らない（`not_read` の `did_you_mean` が案内する）。`protect_supported` と `capability_tags` は、使える時か送られた時だけ入る。有料の検索は前のまま。
- **%2F を含む道（コードは変えていない）**: 手元の `next dev` では `/docs%2Fapi` は 404 の案内で、本番だけ 500（`x-matched-path: /500`）。本番で 500 になるのは、解いた道が実在する時だけ。直しの案: `src/proxy.ts` で、先頭 URL と /find・/tx の振り分けの後に、道に `%2F`・`%5C` がある GET と HEAD だけを見る。1 回だけ解いた道が `DOCS_MD_PAGES` などの決まった表にあれば、表の道へ 308。無ければ `/not-found/text` か `/not-found/page` へ書き換える。行き先は表からだけ取り、打たれた文字から作らない。Vercel のプレビューで確かめてから入れる。
