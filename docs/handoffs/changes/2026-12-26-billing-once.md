## 2026-12-26 billing-once

One Stripe subscription checkout and one living subscription per account. Stripe lists drive checkout, USDC Pro, and webhooks instead of DB-only guards.

- `subscription-guard.ts` lists subscriptions and open checkout sessions (full pages), dedupes after create, idempotent customer create, USDC block from live Stripe, webhook merge rules, pro-open sweep offset.
- Billing return URLs carry `kind=subscription` or `kind=prepaid`; dashboard polls up to 2 minutes after subscription success.
- Seller plan browser: `seller_plan_payment_open` copy starts with "This signature was not charged." Paid flow links to `/sellers/<host>`.
- Tests: `tests/billing-once.test.ts`. Updated `seller-plan-browser-pay.test.ts` lines for design item 13 payment-open copy only.