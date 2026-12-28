## 2026-12-28 引数を間違えた時に、どれが余分かと直した呼び出しを答える

- **何を**: `rejectUnknownQuery` に 4 つ目の引数（その口の道と検査）を足した。渡した口の 400 `invalid_query` は、`not_read`（読まない名前と did_you_mean。`ignored_query` と同じ作り・同じ隠し方・10 個まで）と `call`（読める引数だけで組み直した URL）を持ち、message が最初の 1 つを名指しする。同じ名前の重複は「url was sent 2 times」。文と URL は `src/lib/api/query-fault.ts`。
  - `call` は、その口の検査を通る時だけ出す。値が無い・壊れている・違う値が 2 つある・鍵に見える値か問い合わせの文字列つきの url の時は出さない。
  - `/check` と `/decision?url=` に上限の名前（`isSpendLimit`）を送られたら、上限を読まないと言い、読む口（`/resources/{resource_id}/decision` の `amount_usd` と `max_per_tx_usd`）への順番を文で言う。値段と resource_id が要るので、そのまま送れる URL は出さない。
  - `/check` の `endpoint` に URL を入れた時は、endpoint は出品の id だと言い、`call` に url で組み直した物を置く。
  - `after-pay`・`after-pay/refund-basis`・`payment-proof` の `invalid_transaction` は、その網の形と例を言う。検査・形・例は `src/lib/validation/settlement-tx.ts` の 1 つの表。
- **なぜ**: 本番で、allowed の一覧だけでは何が余分か分からず、上限を付けたつもりの呼び手が直せなかった。
- **影響**: 欄は足すだけ。HTTP の番号・`error` の語・`allowed`・断る条件・キャッシュは同じ。`paid/check` と `paid/find` は 4 つ目を渡さず、答えは前と同じ。`call` を出さない口: presign（本文が要る）、evidence・receipts/{id}・proof・judgments（道に呼び手の文字が入る）、agent-trust・erc8004/check（値の組み合わせの検査が鎖の読みの中にある）。
