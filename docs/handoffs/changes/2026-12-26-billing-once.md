## 2026-12-26 billing-once-r4

Round 4: 断る時・プラン変更の前も含め、答えを返す直前に開いた subscription Checkout を `closeOpenSubscriptionSessions` で0枚または1枚にそろえる。USDC settle は生きた契約の先読みで戻らず、閉じてから一覧を読む1本。ダッシュボードの支払い待ち文は同時に2つ出さない。pro-open-sweep のずらしは候補件数を法にする。

- `subscription-guard.ts`: `closeOpenSubscriptionSessions` / `finishSubscriptionCheckout`、拒否経路の close、USDC 用 `expireOpenSubscriptionCheckouts` の置き換え。
- `checkout-handler.ts`: DB の契約番号枝でプラン変更の前に keepId=null で close。
- `pro-usdc-core.ts`: settle 前の early `stripeProGate` を外す。
- `page.tsx`: 定期 success で待ち中は1文だけ。
- 試験: 表の拒否行・組み合わせ1本・USDC は settle 前 close・route POST 認証・pg の一覧失敗と subscription id。変異 20 本（B17–B20 追加）。