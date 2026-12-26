## 2026-12-26 billing-once-r2

Round 2: Stripe subscription list is the source of truth for plan and subscription id. Checkout reads open sessions before subscriptions; only complete sessions with an empty subscription block new checkout. Webhook events sync through `syncAccountBillingFromStripe` instead of writing subscription id on `checkout.session.completed`.

- `subscription-guard.ts`: `resolveAccountBillingFromStripeList`, read-order fix, `checkout_changed_try_again`, expire via session retrieve, USDC post-expire living check path unchanged in guard but handler restores `usdcBlockedByStripePro` when Stripe is off or customer is missing.
- Webhook: customer id on completed checkout only, then list sync; 500 when Stripe is unreadable.
- Dashboard: after plan updates, success line is "Your plan is active." only (not stacked with the waiting copy).
- Removed unused `createCheckoutSession` from `stripe.ts`.
- Tests: expanded `billing-once.test.ts` (table rows, static guards for mutations). Mutation script: 11 variants with per-id arg and 90s cap.
- Alerts: `billing_two_subscriptions` via `logServerInfoSafe` (no dedicated ALERTS column).