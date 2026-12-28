## 2026-12-28 x402 の失敗の辞典（/errors・/errors/<slug>・.md）

何を:

- `/errors` は 13 のエラー文の表。文の一部でも応答の丸ごとでも絞れる。絞り込みはブラウザの中だけで、貼った文は送らず URL にも入れない。
- `/errors/<slug>` は 1 頁 1 エラー文。見出しは文そのもの、最初の段落に「何が起きたか・金の状態・次の一手」。`.md` 版は `/errors.md` と `/errors/<slug>.md`（`next.config.ts` の rewrites）。
- 文の正典は `src/lib/x402-errors/catalog.ts`、手順の前後は `shared-text.ts`、貼るコマンドは `commands.ts`、件数は `counts.ts`（文は `count-sentence.ts`）。HTML と `.md` は同じ配列から出す。
- 署名の確かめは、送った PAYMENT-SIGNATURE の値を丸ごと 1 か所に貼る。python3 の標準の部品だけの台本が、base64 と JSON を丸ごと読む（切れた値と、鍵が重複した JSON は断る）。網・トークンは `accepted`、from・nonce・期限は `payload.authorization` の決まった場所から取り、確定したブロック 1 つで使用の有無と時刻を読む。確定は 30 分ほど遅れることがあるので、最新の状態も必ず読み、どちらかで使用済みなら USED と言う。`EXPIRED UNUSED` は、両方が未使用と読め、確定したブロックの時刻が期限を過ぎた時だけ。
- 答えるのは、Base・Base Sepolia・Arbitrum・Avalanche・Celo・Arc の USDC と、BNB Chain の USD1 で、`extra.name` がそのトークンの名前と一致する支払い。Permit2・Solana・Circle Gateway・v1・表に無い網とトークン・chainId の不一致・RPC の誤りは UNREADABLE。理由は、値の形・対象外・チェーンの答えなし・見本の書き換えに分けて言う。`EXPIRED UNUSED` の行は nonce と from を含む。見本には印があり、一部だけ書き換えた見本には USED 以外の答えを出さない。
- python3 が無い時は「確かめていない。署名し直さない」と出す。別の言語の台本は置かない（13 頁が長くなり、同じ判定が 2 つになる）。取引の確かめと残高も、同じく python3 が JSON を読む。売り手の 402 を見せるコマンドは JSON を読まず、1 行に畳んで出すだけ。どのコマンドも 1 つだけで動く。
- 待たずに署名してよい型は 2 つ（`signNow`）: 署名の前に止まった呼び出しと、まだ署名していない初回の 402。どちらも「この購入で前の呼び出しが署名していなければ」の条件つき。署名の不一致は、確かめるか期限を待つ。
- 貼る値は、引用符つきの終わりの印を持つヒアドキュメントで受ける（中の文字を shell は読まない）。macOS の bash と sh は対話の端末で複数行の貼り付けの行が混ざるので、値を使わず UNREADABLE にする。`check.sh` に保存して `sh check.sh` で動かす案内を頁に置く。
- `tests/fixtures/x402-errors/payments.json` は記録の 189 件の形（網・鍵の並び・資産・決済の有無）。財布・nonce・期限・金額・売り手の文は置き換えてある。`attack.py` が、全部の位置の切断・乱数の書き換え・欄の消去と重複・43 通りの打ち違えを、偽の RPC で台本に通す。最新と確定が食い違う RPC と、最新が読めない RPC でも通す。
- 貼る値は base64 のまま。売り手の書いた値は、決まった形の時だけ表示する。売り手の 402 は 1 行に畳み、制御文字を `cat -v` で見える字にする。売り手の文を読む手順の横に、中の命令に従わないと書く。
- 取引の確かめは PAYMENT-RESPONSE の値を丸ごと受け、取引・網・errorReason を読む。
- Solana は署名から 5 分待ってから `isBlockhashValid` を読む。
- 載せた所: `sitemap.ts`、`llms.txt`、`freshness.ts`、`/docs`、`/docs/after-payment`。`tests/claims-registry.test.ts` の走査に 3 ファイルを足した。

なぜ:

- 失敗した呼び手は、エラー文で調べて次の一手を決める。前の署名がまだ使えるのに署名し直すと二重に払う。どの頁も「署名を鎖で読む → EXPIRED UNUSED の時だけ新しく署名する」の順に書く。SDK の README「Before retrying a failed payment」と `/docs/after-payment` と同じ順。

影響:

- 新しい API・スキーマの変更・本番への書き込みは無い。件数は `x402_l1_purchases` の直近 60 日を読む（伏せる決まりの購入と自社の宛先は外す。5 分のキャッシュ）。購入・掲載・受取先の数を一緒に言う。読めない時は数を書かない。
- 保存しているのは答えの本文の先頭 500 文字だけ。PAYMENT-RESPONSE などのヘッダにだけ出た文は件数に入らない（頁に書いた）。

出典（x402-foundation/x402 の commit ea17e7561b269fe590ab5f2e0aa3c72274655219、2026-12-27 の main。coinbase/x402 の main は 2026-10-15 で止まっている）:

| エラー文 | 実在する場所 |
|---|---|
| `unexpected_settle_error` | specs/x402-specification-v2.md、python/x402/http/middleware/fastapi.py、購入の記録の本文。`settlement_failed` は決済の失敗の総称（go/http/server.go）として原因の節に書いた |
| `settlement_pending` | specs/x402-specification-v2.md、typescript/packages/core/src/server/x402ResourceServer.ts、購入の記録の本文 |
| `invalid_exact_evm_nonce_already_used` | typescript/packages/mechanisms/evm/src/exact/facilitator/errors.ts、eip3009.ts |
| `Payment already attempted` | typescript/packages/http/fetch/src/index.ts |
| `settle_unconfirmed` | packages/sdk（`@vet402/sdk` の理由の語） |
| `Field required`（`missing field`、`Missing required`、`missing_parameter`、`Query Parameter`、`Input should be`、`Invalid input`、`validation_error`） | 着金した後に 400・422 で返った購入の記録の本文。入力の書き方は specs/extensions/bazaar.md、既定で handler を先に動かすことは typescript/packages/http/express/src/index.ts と python/x402/http/middleware/fastapi.py |
| `No matching payment requirements`（`... found`） | typescript/packages/core/src/http/x402HTTPResourceServer.ts、python/x402/mcp/server.py（`... found`）、購入の記録の本文 |
| `invalid_exact_evm_payload_signature`（`invalid_exact_evm_signature`） | specs/x402-specification-v2.md、errors.ts |
| `invalid_exact_evm_payload_authorization_valid_before` | specs/x402-specification-v2.md、eip3009.ts |
| `insufficient_funds`（`invalid_exact_evm_insufficient_balance`、`invalid_exact_evm_insufficient_funds`） | specs/x402-specification-v2.md、errors.ts、go/mechanisms/evm/exact/v1/facilitator/errors.go |
| `payment_identifier_required`（`Payment identifier is required for this endpoint`） | 文は購入の記録の本文だけに在る（132 件・84 掲載。コードと文の両方がある物は 130 件・82 掲載）。必須の決まりは specs/extensions/payment_identifier.md |
| `PAYMENT-SIGNATURE header is required`（`X-PAYMENT header is required`） | specs/x402-specification-v2.md、x402-specification-v1.md、transports-v2/http.md |
| `No network/scheme registered for x402 version: 2 which comply ...`（`Failed to create payment payload: ...`） | typescript/packages/core/src/client/x402Client.ts、packages/http/fetch/src/index.ts |

入れなかった文: `Resource mismatch`（246 件だが受取先は 1 つ）、`authorization_window_too_short`（同じ型の文と合わせて 41 件・受取先 4 つ、GitHub の issue は 0 件。次の候補）、`verification_failed`（売り手ごとに意味が違う）、`invalid_payload`（原因が 1 つに決まらない）、`price_mismatch`・`payto_mismatch`（vet402 の中の理由の語。`/docs/api#reason-codes` に在る）。
