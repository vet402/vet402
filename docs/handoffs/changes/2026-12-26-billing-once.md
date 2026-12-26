## 2026-12-26 billing-once-r4

Round 4: 断る時・プラン変更の前も含め、答えを返す直前に開いた subscription Checkout を `closeOpenSubscriptionSessions` で0枚または1枚にそろえる。USDC settle は生きた契約の先読みで戻らず、閉じてから一覧を読む1本。ダッシュボードの支払い待ち文は同時に2つ出さない。pro-open-sweep のずらしは候補件数を法にする。

- `subscription-guard.ts`: `closeOpenSubscriptionSessions` / `finishSubscriptionCheckout`、拒否経路の close、USDC 用 `expireOpenSubscriptionCheckouts` の置き換え。
- `checkout-handler.ts`: DB の契約番号枝でプラン変更の前に keepId=null で close。
- `pro-usdc-core.ts`: settle 前の early `stripeProGate` を外す。
- `page.tsx`: 定期 success で待ち中は1文だけ。
- 試験: 表の拒否行・組み合わせ1本・USDC は settle 前 close・route POST 認証・pg の一覧失敗と subscription id。変異 20 本（B17–B20 追加）。
- Every answer leaves through one path. It closes every subscription checkout except the one it returns, and a refusal leaves none open. A page seen once is remembered, so it is closed even when a later list fails.
- After a new checkout is made, a page paid in another tab turns the answer into `subscription_payment_pending`.
- The open-row sweep reads up to 1000 candidates and checks 16 of them per hour as a ring, so rows that never resolve do not hide the ones behind them.
- Round 6: a checkout that is already complete but whose subscription is not listed yet counts as a card payment. USDC is not settled, and after a USDC term is granted it is logged as `billing_card_and_usdc` with the customer and session ids. A living subscription after the grant is logged the same way.
- The Stripe webhook never writes `free` over a USDC term that is still running (`applyAccountBilling` decides in one SQL statement), reads Stripe again after writing until the two agree, and logs `billing_two_subscriptions` or `billing_card_and_usdc`. A paid checkout with no account, or no database, answers 500 so Stripe sends it again.
- Round 7: a stored signature that is sent again (`received`, `released`, or `settling` that was never sent) used to settle without reading Stripe. `claimAndSettle` is the only place that settles, and it now runs `cardSideRefusal` first unless this same request already passed it. The keyed route and the keyless route both do this. If another request finished the same signature while Stripe was being read, its result is returned.
