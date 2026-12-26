## 2026-12-26 billing-once-r3

Round 3 (design items 24–32): primary pick prefers active/trialing; dead stored ids treat as payment-pending; post-dedupe retrieve; `logServerErrorSafe` for two-sub alert; dashboard errors centralized; prepaid return polling; shared Pro Stripe guard on keyless; behavioral + pg tests; 15 mutation variants.

- `subscription-guard.ts`: `livingPoolForPrimaryPick`, dead-stored pending rule, post-expire retrieve, sync list errors → 500.
- `errors.ts` / `page.tsx`: billing error strings and prepaid poll mirror subscription.
- `pro-usdc-handler.ts` / `pro-keyless-*`: `buildProStripeGuardDeps`, `proStripeExpireAndGate`.
- Tests: `billing-once.test.ts` (behavior), `billing-once.pg.test.ts` (webhook + checkout POST); mutations 15 with optional `TEST_DATABASE_URL` for B10.
- POST /api/billing/checkout の中身は src/lib/billing/checkout-handler.ts に移した（route.ts は HTTP の口だけを export できる）。文を読む既存の試験2本は、同じ条件のまま両方のファイルを読む。
- 鍵なし Pro の Stripe の関門は、署名がもう使われていた時には働かない（お金が動いたかもしれないので、鎖の答えを返す）。
- 前払いで戻った時に比べる残りは、支払い画面へ行く直前にブラウザのセッションに覚えた値。
