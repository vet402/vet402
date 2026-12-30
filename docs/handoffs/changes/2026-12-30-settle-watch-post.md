## 2026-12-30 Settle Watch の見せ方の記事（/blog/settle-watch-delivery・.md）

- 本文は `src/lib/answers/settle-watch.ts`。Settle Watch の Ben McAlilly が全文を見て公開を了承した文なので、言い回しを変えない。足したのは、相手の提案の「公開された受取先と、vet402 の最新の届いた購入の受取先」の段落だけ。
- 日付と件数は `samples.ts` の `SETTLE_WATCH_SAMPLE`。公開の日に `npx tsx scripts/settle-watch-refresh.ts` で取り直す（読むだけ・鍵なし）。公開の日付も同じ値から出る。頁の行が 1 of 1 でない時、住所が 1 つでも合わない時は、書かずに止まる。
- payouts.json は XRPL の住所も小文字にする。EVM の外の住所は大文字小文字で別の物なので、小文字だけ同じ時は売り手の `/.well-known/x402-payto.json` で確かめる。
- 記事の本文のリンクは自サイトだけ（`tests/answer-pages.test.ts`）。外の頁は `BlogPost.sources` に置き、本文の下の Sources と `.md` に出す。
- `llms.txt` は 1 行足し、重なる言い換え 3 か所を短くした。全体は前より小さい。
