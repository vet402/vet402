## 2026-12-28 Daily Stripe billing config check

- New cron `GET /api/cron/billing-config-check` (Vercel `35 1 * * *` UTC, once per day) reads Stripe only: `prices.retrieve` and paginated `webhookEndpoints.list`.
- Expected amounts and currencies come from `BILLING_PLANS` and `PREPAID_PACKS`. The webhook events come from a fixed list, and a test compares that list with the cases in `src/app/api/billing/webhook/route.ts`.
- HTTP 200 only when every item is `ok`. Any mismatch, unread, or missing env yields HTTP 500. The JSON body is `{ ok: true }`, `{ ok: false, error: "billing_config_check_failed" }`, `{ error: "forbidden" }`, or `{ ok: false, error: "cron_failed", job }`. Logs carry the item name, status, and mismatch word only (no keys, price ids, webhook ids, or URLs).
- Tests: `tests/billing-config-check.test.ts` and `scripts/test-mutations-billing-config-check.mjs` (eight mutations, all must fail).
