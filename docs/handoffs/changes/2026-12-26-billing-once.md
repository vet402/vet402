## 2026-12-26 billing-once-r3

Round 3 (design items 24–32): primary pick prefers active/trialing; dead stored ids treat as payment-pending; post-dedupe retrieve; `logServerErrorSafe` for two-sub alert; dashboard errors centralized; prepaid return polling; shared Pro Stripe guard on keyless; behavioral + pg tests; 15 mutation variants.

- `subscription-guard.ts`: `livingPoolForPrimaryPick`, dead-stored pending rule, post-expire retrieve, sync list errors → 500.
- `errors.ts` / `page.tsx`: billing error strings and prepaid poll mirror subscription.
- `pro-usdc-handler.ts` / `pro-keyless-*`: `buildProStripeGuardDeps`, `proStripeExpireAndGate`.
- Tests: `billing-once.test.ts` (behavior), `billing-once.pg.test.ts` (webhook + checkout POST); mutations 15 with optional `TEST_DATABASE_URL` for B10.