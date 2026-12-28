## 2026-12-27 billing URLs align with SITE_URL

- Card checkout success/cancel URLs, the billing portal return URL, and the daily Stripe config check webhook target all use `billingBaseUrl()` in `src/lib/billing/base-url.ts`, derived from `SITE_URL` unless `NEXT_PUBLIC_APP_URL` points at loopback for local dev.
- `scripts/setup-stripe-webhook.ts` registers the same five webhook event types as `BILLING_WEBHOOK_EVENTS` and builds the endpoint URL from `billingBaseUrl()`.
- `NEXT_PUBLIC_APP_URL` in `.env.example` and `docs/deployment.md` is documented as loopback-only for Stripe redirects during local work.