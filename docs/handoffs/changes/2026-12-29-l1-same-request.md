## 2026-12-29 L1: 買う要求と同じ要求で 402 を読む

### 何を
- `purchaseOne`（`src/lib/observatory/l1-runner.ts`）: 最初の無払いの要求と、これから払う要求の URL か本文が違う時、払う要求そのものを支払いの見出しなしで1回だけ送り、返った 402 に払う。違わない購入は今までどおり無払い1本。1回の購入の無払いの要求は最大2本。
- 402 から条件を選ぶ部分を `termsFromChallenge` にまとめ、読み直した 402 でも同じ関数を通す。値段・宛先・資産・網の照合、1件の上限、枠、予算、残高、予約は、全部読み直した額で掛かる。
- 受取先・資産・網・支払いの口座・Gateway の別が1回目と違えば署名しない（`sameTermsExceptAmount`）。
- 読み直しで 402 が返らない・時間切れ・条件が変わった時は、署名せず `request_error`（phase `unpaid_same_request`）の行を残す。待ちは2本の合計で `timeoutMs`。
- XRPL・Stellar・Hedera も、読み直した時は 402 の `resource` を支払いに入れる。Tempo の支払い付きの要求にも `accept-payment` を付け、無払いの要求と見出しをそろえた。
- 読み直した行と、宣言の本文が最初の要求と同じで読み直さなかった行には `raw_response_meta.termsReadOnPaidRequest: true`。
- 読み直しの答えが 402 でない・条件が変わった行は、公開の `slo.l1_probe_error_rate_pct` と `l1_7d.request_errors` の分子に入れない（分母には残る。`l0-accuracy.ts` `OWN_RUN_NOT_COMPLETED_SQL`）。答えが無かった行は今までどおり入る。行は `request_error` のままで、3回続いた時の冷却も今までどおり。
- vet402 が送った支払いが、同じ購入で受け取った 402 と食い違っていた古い行: `envelopeDiffersFromChallengeSql`（`src/lib/observatory/envelope-mismatch-sql.ts`）の条件を全部満たす行だけ、分類が `payment_envelope_shape`（vet402 の側）になる。条件は日付・網・方式・行に残した 402 と支払いの差・断りの型。日付で閉じていて、新しい行には付かない。
- それより前の行: `resourceFromOtherRequestSql`（`src/lib/sellers/payment-shape-classification.ts`）の条件を全部満たす行だけ、分類が `payment_envelope_shape`（vet402 の側）になる。

### なぜ
普通の x402 クライアントは、買う要求そのものを払わずに送って 402 を受け取り、それに払う。vet402 の買い方も同じにそろえた。

### 影響
- 判定の規則の版・本番の変数・DB の変更なし。買う順番・頻度・宛先の規則も変えていない。
- 宣言のクエリか本文を足す購入だけ、店へ送る要求が2本から3本になる。
- 分類が変わるのは上の2つの条件を満たす過去の行だけ。届いた事にはならず、既定の判定は WARN のまま。`allow_without_l1=true` の呼び手には、L1 の記録が無い出品と同じ扱いになる。

### 直す時
- 払う要求に新しい違い（見出しなど）を足す時は、`paidRequestDiffers` にも足す。足さないと、違う要求の 402 に払う。
- 試験: `tests/l1-same-request.pg.test.ts`・`tests/l1-same-request-lanes.pg.test.ts`・`tests/l1-same-request-past-rows.pg.test.ts`・`tests/l1-same-request-routes.pg.test.ts`（Celo・own_chain・予約・優先・手の測り直し）。
- `payment_payload`・`challenge_402` を SQL で比べる所は `envelope-mismatch-sql.ts` に置く（支払いのモジュールを import しない）。読み手へは真偽だけを渡す。
