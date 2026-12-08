# 売り手に送る「送った有料の要求」（request-as-sent）

売り手から頼まれた測り直しでは、vet402 が送ったクエリの全部と、支払い以外のヘッダーの名前と値をその売り手に渡す（2026-12-08 x402 Slack で holistis に約束）。行には hash しか残っていないので、`scripts/request-as-sent.ts` で行とその購入の 402（`challenge_402`）から組み立て直し、記録の sha256 と一致したものだけを渡す。決済の経路は変えない。売り手には何も送らない。

## 2026-12-09 からの行は記録をそのまま出す

売り手が頼んだ測り直し（依頼表の `requestedBy` が省略か `seller`）で、送った User-Agent が `vet402` の行は、ランナーが支払い付き要求の URL（クエリ込み・送ったとおり）と、支払い・認可を除くヘッダーを `raw_response_meta.sellerRequestAsSent` に残す（`src/lib/observatory/seller-request-as-sent.ts`）。その行は組み立て直さずに次で出す。出力は売り手へ貼れる英語の文で、送信はしない。

```bash
PGOPTIONS='-c default_transaction_read_only=on' ./node_modules/.bin/tsx scripts/seller-request-as-sent.ts <purchase_id> \
  --db-url-file ~/vouch/.env.production.local
```

- 終了コード: `0` は出した、`1` は断った（記録なし・盲検・vet402 自身の買い直し・行なし）、`2` は使い方か接続の誤り。
- 記録の無い行（12/09 より前・盲検・標本のブラウザ風 UA・vet402 自身の買い直し・通常の購入）は下の組み立て直しを使う。
- このキーは内部専用。公開の書き出し・API・頁は読まない（`tests/seller-request-as-sent.test.ts` が固定）。

## 手順（組み立て直し・12/09 より前の行）

```bash
cd <vouch の worktree>
PGOPTIONS='-c default_transaction_read_only=on' ./node_modules/.bin/tsx scripts/request-as-sent.ts <purchase_id> \
  --db-url-file ~/vouch/.env.production.local
```

- 接続先の URL を環境変数に入れない（`prod_db_env_guard` が止める）。`--db-url-file` はファイルの `DATABASE_URL=` 行を読む。`npx` と `.env.production*` を同じコマンドに書くと同じフックが止めるので、`./node_modules/.bin/tsx` を使う。
- スクリプトは読み取り専用のトランザクション（`BEGIN READ ONLY`）の中でだけ読み、中で `transaction_read_only` が `on` でなければ止まる。
- 終了コード: `0` は verified: true、`1` は断った・verified: false、`2` は使い方か接続の誤り。

## 出力の読み方

- `verified: true` のときだけ `request` がある。`method`・`url`・`path`・`query`（全部の対・送った順）・`headers`（ランナーが付けたもの）・`clientHeaders`（undici の fetch が規則で足すもの）・`paymentHeader`（名前だけ・値は `[redacted]`）・`body`。
- `checks`: `query` と `body` の `sha256_match` が記録と一致した印。`keyOrdersTried` は jsonb で失われたキーの順番を何通り試したか。
- `verified: false` のときは値を出さず `reasons` だけを出す。`*_key_order_search_limit` は探す数の上限で止まった（`--max-key-orders` で上げられる。既定 200,000）。

## 断る行

| reason | なぜ |
|---|---|
| `blind_purchase` | 盲検の行。User-Agent と財布を渡すと盲検の財布が vet402 だと分かる。 |
| `browser_like_user_agent` | 行の `requestUserAgentKind` が `browser_like`。盲検用のブラウザ風の User-Agent で送った行で、その文字列を売り手に渡すと盲検の要求の見分けに使える。 |
| `user_agent_not_recorded` | `requestUserAgentKind` の無い行（2026-12-08 の変更より前）のうち、Integrity 1.3 の発効（2026-12-05）以降の Base 以外の行。標本に当たるとブラウザ風の User-Agent で送るが、盲検の印は付かず、どちらで送ったかが行に無い。 |
| `no_paid_request` | 署名していない（有料の要求を出していない）。 |
| `request_shape_not_recorded` | 2026-09-20 より前の行。メソッドと本文を確かめられない。 |
| `not_linked_to_seller_request` | 売り手の申し込み（`seller-retest-requests.ts` の `requestedBy` が seller の依頼）に結び付かない。`--any` で組み立てられる。 |

`--any` を既定にしなかった理由: 約束は売り手に頼まれた測り直しの分だけなので、既定では他の理由で買った行を組み立てない。依頼は Slack など依頼表の外から来ることがある（holistis は依頼表に無い）ので、断り切らずに明示の引数で開ける。出力の `sellerRequestId` が `null` なら依頼表に結び付いていない。

## 送った User-Agent の種類（2026-12-08 から）

ランナーは支払い付き要求の結果の行に `raw_response_meta.requestUserAgentKind`（`vet402` / `browser_like` / `blind`）を残す（`src/lib/observatory/request-user-agent-kind.ts`）。`vet402` の行は網と日付に依らず組み立てる。生の UA 文字列は残さない（種類から定数が 1 つに決まる）。このキーは内部専用で、公開の書き出し・API・ページは読まない（`tests/request-user-agent-kind.test.ts` が固定）。

## 渡す前に見ること

- `sellerHost` が渡す相手の売り手か。
- 1 本目の要求だけを組み立てる。売り手がリダイレクトした先へのヘッダーと本文は含まない。
- 掲載の URL（オリジン・パス・元からあるクエリ）は、依頼の行なら依頼表と行の payer から、それ以外は読んだ時点の `x402_endpoints.resource_url` から取る。行はここを hash していない。
- `clientHeaders` は行ごとの記録ではない。HTTP/2 で繋がったときは host が `:authority` になり、connection は送らない。
