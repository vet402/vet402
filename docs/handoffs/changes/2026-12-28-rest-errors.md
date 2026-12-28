## 2026-12-28 REST の誤りの答えだけで、次の正しい呼び方が分かる

- **何を**: 誤りの答えに `error`・`message`（正しい形と例）・`documentation` をそろえた（`src/lib/api/error-body.ts` の `errorBody`）。まだそろっていない口は `tests/fixtures/rest-error-shape-frozen.json` に数で凍らせ、増えたら `tests/rest-error-shape.test.ts` が落ちる。直したら一覧の数を下げる。
  - `/resources/{id}/decision`（role=payer）: 呼び手の規則が断った時、`max_per_tx_usd` だけで `amount_usd` が無い時、読まない名前でお金の上限を送られた時は、答えの先頭に `pay:false`・`do`・`answer`・`next` を置く。読まない引数は `ignored_query` に出す。件数にも使う名前（limit・max・n・count）は上限と読まない（max は値に $ か小数がある時だけ）。`recommendation` は変えない。通った時も `pay:true` は出さない。
  - `evidence`・`receipts/{id}`・`receipts/{id}/proof`: check が返す `<network>:<transaction>` でも引ける。`observatory/endpoints/{id}/purchases`: `endpoint_id`（sha256）でも引ける。
  - `observatory/changes`: 読まない引数を `ignored_query` に出し、売り手を別の名前で渡されたら `next` に正しい URL を置く。空の時は `note`。`kys`・`changes` の host と `receipts` の url は、URL と https の無い形も読む。
  - 止まっている口（`seller-attestation`・`protect-bridge/agreed-terms-evaluate`）は `retry:false`。旧スコアは `do_not_use_for_payment:true` と、そのまま打てる代わりの URL。`delivery/annotate` は method の無い item を GET、POST の順に探し、無い時は `delivery_reason`。`judgments/latest.json` は目次。`/.well-known/agent.json` は 308 のまま本文にも同じ中身。
- **なぜ**: 初めて使う AI が、誤りの語だけでは直せず止まるか、効いていない上限のまま払う側に進んでいた。
- **影響**: 欄は足すだけで、HTTP の番号と `error` の語はそのまま。例外は次の 4 つ: 今まで 400 だった `<network>:<transaction>`・sha256・URL の host が 200 か 404 になる、`latest.json` が 404 から 200、agreed-terms-evaluate の空の 404 に本文が付く、DB を読めない時でも形の違う purchase_id は 503 でなく 400。uuid で引く時の DB の読みは増えない（新しい 2 つの形だけ、索引で 1 回）。`resolve` の https の無い URL は 400 のまま、打てる `next` を足した。
