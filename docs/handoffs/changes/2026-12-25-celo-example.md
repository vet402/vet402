## 2026-12-25 鍵の発行の直後と /connect に、判定が返る Celo の例を1つ出す。/watch を実際の動きに合わせる

- **何を**: サインアップの画面・鍵の画面・案内メール・`/connect` の curl に、いま ALLOW が返る Celo の出品を1つ出す（`src/lib/docs/celo-example.ts` が10分ごとに選び直す。無い時は何も出さない）。`/connect` に売り手の見張りの1行を足した。`/watch` は、売り手の見張りが開いている時（`PAID_CHANGE_NOTIFY=1`）は登録の手順を出し、閉じている時は前と同じ「まだ無い」と受付の欄を出す。トップの「Get an email when a seller changes」の行き先を、売り手を足せない `/dashboard/lists` から `/watch` に変えた。
- **分けた物**: `/connect` の鍵つきの手順（@vet402/sdk 0.14.0 が要る）は PR 599 に残し、npm の公開の後に出す。
- **なぜ**: 本番では見張りがもう動いているのに、`/watch` は「まだ知らせを送らない」と書いていた。
