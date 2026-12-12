# 応答署名鍵の分離（設計）

日付: 2026-12-12。D-9 は「今週は移さない。移し先は、この設計書を見てからオーナーが決める」（K-14）。この文書は実装しない。鍵の値は書かない。

移し先（K-14、2026-12-12 オーナー確定）: **B（署名だけをする別のサービス。同じ Vercel のアカウントの別プロジェクト）**。理由: 新しい契約や外部の請求先が増えない（A は GCP の契約と従量の請求が増える）。秘密鍵が応答を返す関数のメモリから出る。公開のヘッダ形式と `alg=ed25519` は変えないので、検証側は変わらない。実装は別の仕様で行い、この文書は実装しない。

## 1. 鍵の形式

コードは `src/lib/signing/response-signature.ts`。仕様が指した 124 行目は、今も環境変数を読む行である。読み込み関数 `loadSigningKey` は 122 行目から。

- 環境変数 `VET402_RESPONSE_SIGNING_KEY` は、Ed25519 秘密鍵の PKCS#8 DER を base64 にした文字列。`createPrivateKey({ format: "der", type: "pkcs8" })` で読む。
- `asymmetricKeyType` が `ed25519` でないとき、未設定のとき、DER として読めないときは、署名を付けない。応答本文は返す。警告はプロセスごとに 1 回（`logServerWarnSafe`）。
- 公開鍵は JWK。`kty` は `OKP`、`crv` は `Ed25519`、`alg` は `EdDSA`、`use` は `sig`。`x` は生の 32 バイト公開鍵の base64url。
- `kid` は、その 32 バイトの SHA-256 の先頭 16 桁の 16 進（`kidFromPublicKey`、68–70 行目）。
- 応答ヘッダ `Vet402-Signature` は `v=1; alg=ed25519; keyid=<kid>; signed_at=<UTC 秒>; sig=<base64url>`。署名対象は `{ v: 1, path, signedAt, body }` の JCS（RFC 8785）。
- 前の公開鍵は `VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK`。公開 JWK の JSON だけを読む。`kty` / `crv` / `x`（43 文字の base64url、32 バイト）/ `kid`（16 桁の 16 進）が合わないものは捨てる。
- いま署名する鍵の `valid_from` は `VET402_RESPONSE_SIGNING_VALID_FROM`。暦日でなければ null。`valid_until` は null。
- 同じ秘密鍵を `signBytesWithResponseKey` が購入受領証にも使う。新しい鍵は作らない。鍵を移すときは、応答署名と受領証の両方が移る。
- 読んだ秘密鍵は、ウォームなインスタンスのメモリに残る（`cachedKey`）。環境変数を替えても、そのインスタンスは再起動まで古い鍵で署名する。

検証の説明は `docs/response-signatures.md`。公開の配布は `GET /.well-known/vet402-keys.json`（`src/app/.well-known/vet402-keys.json/route.ts`）。鍵が無いときは `{"keys":[]}`。

## 2. A と B

今日の署名は、応答を返すプロセスの中の `node:crypto` `sign` である（`signedJson`、280 行目付近）。ネットワークは増えない。費用の請求は、いまの Vercel 関数の中に含まれる。遅延と費用のミリ秒・金額は、この設計では測っていない。

失敗したときの今日の挙動: 鍵が無い、形式が違う、本文が署名できない、のどれでも、ヘッダを付けずに本文を返す。要求は失敗にしない。

### A. クラウド KMS

D-9 の例は、GCP KMS の Ed25519。例であり、選定ではない。

- 遅延: 署名のたびに KMS への 1 往復が増える。数値は測っていない。
- 費用: 署名回数に応じた KMS の請求。金額は測っていない。
- 失敗: KMS が落ちたとき、今日と同じくヘッダを省いて本文を返すか、応答自体を失敗にするか。この文書では選ばない。今日のコードは、署名できないとき本文を返す。
- 秘密鍵は Vercel の関数のメモリに載らない。`kid` の計算に使う公開鍵は、関数側に残る。

### B. 署名だけをする別のサービス

別の Vercel プロジェクトや Worker が、署名対象のバイト列を受け、署名を返す。

- 遅延: 署名のたびに、そのサービスへの 1 往復が増える。数値は測っていない。
- 費用: そのサービスのホスティング。金額は測っていない。
- 失敗: サービスが落ちたときの選択は A と同じ。今日のコードは、署名できないとき本文を返す。
- 秘密鍵は vet402 の関数から出る。署名対象の本文は、そのサービスに渡る。

A も B も、公開のヘッダ形式と `alg=ed25519` を変えないなら、検証側の手順は変わらない。曲線やヘッダ形式を変えると、下の検証側が壊れる。

## 3. 検証側への影響

- `docs/response-signatures.md` の Node.js の手順は、`GET /.well-known/vet402-keys.json` から `kid` で公開鍵を探し、JCS を `verify` する。
- CLI は 2 本ある。`scripts/verify-receipt.ts` は、保存した JWKS ファイルから `kid` で Ed25519 公開鍵を探し、購入受領証（接頭辞 `vet402-purchase-receipt.v1.`）を検証する。ネットワークは使わない。`scripts/wallets-export-reconcile.ts` は、本番の `GET /.well-known/vet402-keys.json` と `Vet402-Signature` で `/api/v1/wallets` を検証する。どちらも `alg` が `ed25519` で、`kid` が JWKS にあることを前提にする。
- `parseVet402SignatureHeader` は `alg` が `ed25519` であること、`sig` が 64 バイトであることを要求する。別のアルゴリズムにすると、このパーサと、文書の検証例が合わなくなる。
- `verifyResponseSignature` は `kid` で鍵を探す。`valid_from` / `valid_until` の外でも、署名自体は拒否しない（`docs/response-signatures.md` の「A signature check matches kid」）。
- 秘密鍵の置き場所が変わっても、公開の `x` と `kid` が同じなら、JWKS の形は変わらない。新しい鍵対にすると `kid` と `x` が変わる。古い署名を検証するには、古い公開鍵を JWKS に残す。

## 4. 移行

コードは、いまの鍵と前の公開鍵を同時に JWKS へ出せる（`getResponseSigningJwks`）。

1. 新しい Ed25519 PKCS#8 を作り、`VET402_RESPONSE_SIGNING_KEY` をそれに替える。値はこの文書に書かない。作るのは Takeshi。
2. 古い公開鍵を `VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK` に入れる。秘密鍵は入れない。
3. デプロイして、メモリに残った古い秘密鍵を捨てる。
4. `GET /.well-known/vet402-keys.json` に、新しい `kid` と古い `kid` の両方が出ることを見る。
5. 並べて出す期間の長さは、仕様が決めていない。この文書では日数を置かない。

期間のあと、古い公開鍵を外すかどうかは、K-14 の決定のあと別の仕様で決める。この文書では外さない。

## 5. 戻し方

実装が環境変数の値だけのときは、前の秘密鍵を `VET402_RESPONSE_SIGNING_KEY` に戻し、`VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK` を戻し、デプロイする。ウォームなインスタンスは再起動までメモリの鍵を使うので、デプロイで入れ替える。

あとからコードを変える実装 PR が出たときは、その PR を revert する。この設計書の追加は、コードの挙動を変えない。戻すときは、このファイルの commit を revert する。
