## 2026-12-23 承認払いの2つの tool の答えに「次にやること」を入れる（ワンストップ S1）

- **何を**: `request_payment_approval` の成功と `get_payment_approval` の答えに `next_step`（文）と `next_action`（`NextActionV1` の欄 + `mcp_args_needed`・`retry_after_seconds`）を足した。`get_payment_approval` には `record_url`（売り手の記録ページ）も足した。ヘッダを取り出した後の呼び出しでは、Base の USDC の `authorizationState` とブロックの時刻を読み、使用済み・未使用で期限切れ・未使用で期限内・読めない、を分ける（`src/lib/approve/authorization-use.ts`）。
- **なぜ**: 承認の後の「受け取り→届いたか→記録」を AI が自分で組み立てていた。ヘッダを受け取り損ねた時に、前の署名が生きているまま新しい承認を求めると二重に払いうる。
- **影響**: 欄は足すだけで、金額・宛先・署名の検証・DB の列は変えていない。`get_payment_approval` はチェーンを読む時があるので `openWorldHint` を true にした。旗は無い。新しい承認へ進めるのは、署名が無いと行で分かる時か、未使用のまま期限が過ぎたとチェーンで読めた時だけ（`tests/approve-next-action.test.ts`）。
- **直した不具合**: `request_payment_approval` の成功の答えに、`outputSchema`（strict）に無い内部の印 `ok` が載っていた。MCP のサーバーが出力の検査で断り、成功がエラー（`Output validation error`）に変わる。`ok` を落として返すようにした。`tests/approve-next-action.test.ts` の「MCP entry」が、本番の route と同じ MCP のサーバーを通して確かめる。
- **点検の後の直し**: 期限切れにする更新が 0 行なら行を読み直す（署名と競った時に「署名なしの期限切れ」と言わない）。待つ間隔を 15 秒から 30 秒へ。`get_payment_approval` に 1 分 30 回の別枠。`max_amount_usd` が 2.01 などの時に浮動小数の端数で例外になっていた計算を、6 桁の単位へ切り捨てる 1 つの関数にまとめた。
