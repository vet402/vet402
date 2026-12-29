## 2026-12-29 入口が最初に勧める呼び方を、短い文の答えにした

- `/index.md`（`src/lib/front-door/entry.ts`）の最初の呼び方を `curl -sL 'https://vet402.com/https://api.exa.ai/search'` に変えた。答えの見本と語ごとの読み方をすぐ後に置き、JSON の check は、? か 2 つ目の // のある URL・method を選ぶ時・欄で読む時・presign の前に残した。
- 長さの決まりは2つ: 頁は 3,500 バイト・1,050 トークン以内（今は 3,444 バイト）、頁と短い答えの合計は 6,000 バイト以内。
- 短い答え（`src/lib/url-prefix/answer.ts`）の2行目に `Method:` を足した。掲載のある時だけ出す。`/observatory/e/<id>.md` の答えの節にも同じ行が出る。
- 同じ URL に別の method の掲載もあると言う行は見送った。掲載のある URL の check の答えにはその欄が無く、足すには DB の読みが増える。記録の無い URL では、前から1行目と Next が別の method を言う。
- 短い答えの「In the 402」の額は 402 と同じ桁なので、そのまま比べる。10^12 倍・10 倍の直しは JSON の `verified_terms` だけ。試験が両方の文を全文で固定する。
- 同じ順番に直した面: `public/llms.txt`・404 の文字・`/docs/api.md`・`/blog/which-x402-apis-actually-work`。
- check の JSON は変えていない。
