## 2026-12-23 お金を受け取る入口で、払った人が二重に取られず、同じ署名の再送で必ず結果を受け取れるようにする

- **何を**: 独立の監査（高4・中4・低9）の直し。鍵なし Pro・売り手枠・Pro は期限の検査より先に既存の行を読む。鍵なしの超過分と有料の RWA 2 本は有料チェックの芯（`handleSchemePaidCore` と `payment_authorizations`）に載せた。USDG（4663・Permit2）は `src/lib/paid-check/usdg-chain-resolver.ts` がチェーンで確かめる。HEAD は支払いのヘッダを読まない。人が署名する 3 本の `maxTimeoutSeconds` は 120 → 900、残り時間の下限は 36 秒。断りの答えは `detail` で次の手を言う（`src/lib/x402/next-step.ts`）。
- **なぜ**: 払った後に応答を失った人へ、新しい支払い条件だけを返して二重に払わせていた。facilitator が送金の後に「失敗」と答えた時も「課金していない」と言っていた。
- **影響**: 額・宛先・asset・ネットワークの検査と、nonce の一度きりは変えていない。使用済みの nonce と放送の後かもしれない失敗は、402 ではなく 202 と `charged: "unknown"`。超過分と有料の RWA は、支払いの記録を読めない時に 503 で止まる。USDG の売上も台帳に入る（route は `rwa:paid:usdg`）。前払いの webhook は、払われた price が設定と合わない時に 500 を返し、Stripe に送り直させる。
- **DB**: `scripts/sql/2026-12-23-pro-one-open-per-account.sql`（足すだけの一意 index）。今のコードでも新しいコードでも動く。先でも後でも当てられる。当てる前は、決済の直前の読み直しだけで 2 本目を止める。口座ごとに開いた Pro の行が 2 本以上あると失敗するので、その時は cron が閉じるのを待ってから当て直す。
- **戻す時**: USDG の行ができた後に前のコードへ戻すと、前の cron がその行を Base で読み、「未使用で期限切れ」と閉じる。戻す前に、開いた `eip155:4663` の行が 0 本かを見る。
- **独立点検の後の直し（同じ日）**: 放送された署名は公開の取引から組み直せるので、鍵なし Pro の鍵の平文は settle を送ったその要求の答えだけに載せる。再送・回復・cron の後は `key_recovery`（財布の別の署名）で渡す。有効な鍵が 1 本も無い口座にも新しい鍵を作る。記録より先にチェーンで使われた署名では、鍵つき Pro と売り手枠を付けない（409 `payment_already_used`・`charged: "unknown"`・連絡先つき）。
- **再送の期限と回数**: 有料チェック・有料 find・RWA 2 本・超過分の、払い終えた署名の再送は、`validBefore` から 24 時間・呼び手の IP ごとに 10 回まで（410 `resend_window_over`・429 `resend_limit_reached`）。答えは保存しない。数は `ip_rate_limits` に、支払いと IP を混ぜたハッシュで持つ。
- **契約の変更**: 有料 find は、払い終えた署名を別の `q`・`url` で送ると 409 `payment_bound_to_another_request`。前は元の検索の答えを返し、他人が払い手の検索語を読めた。
- **ポリシー**: `payment_authorizations`、売り手枠と Pro の表、保持の 2 か所、委託先に Dexter と Robinhood Chain の RPC（オーナー承認 12/23 13:41）。
