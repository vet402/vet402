## 2026-12-26 One account, one payment: card and USDC

The rule: vet402 takes a payment for Pro only after it has read, in the same request, that the account has no other way of paying for it. If something cannot be read, this request sends nothing and no plan is changed.

- `src/lib/billing/subscription-guard.ts` holds the card side. An account has one open subscription checkout at most. Every answer leaves through `finishSubscriptionCheckout`, which closes every other open checkout, and a refusal leaves none open. A completed checkout counts as a card payment, also before its subscription is listed.
- `claimAndSettle` in `pro-usdc-core.ts` and `pro-keyless-core.ts` are the only places that settle USDC for Pro. After `claim` and `yieldToRivalPayment`, both call `openSendGate` in `pro-send-gate.ts` once, immediately before `markSending`. Preflight (`preflightCardRefusal`) can refuse earlier but never authorizes a send. A gate that cannot read, or that is too late, answers `charged: "unknown"`, because the same signature may be sent by another request right after. `charged: false` is said only for a lasting refusal, and `uncharged` reads the row as the last step before it. A facilitator that does not answer verify is also `charged: "unknown"`.
- A row in `pending` is never claimed again. A resend reads the chain for it and settles the row from what the chain shows.
- Card checkout reads in-flight USDC (`proPaymentInFlight`) before account term and before an in-place plan change, then closes the session on refusal (`usdc_payment_in_progress` when USDC is settling, pending, or settled without grant).
- `closeOpenSubscriptionSessions` treats a completed checkout with a subscription id as a card payment when that id is not already on the Stripe list, by retrieving the subscription. Listed ids and the account’s current subscription id are not re-fetched (so an old completed checkout for the live subscription does not block a plan change).
- `uncharged` always re-reads the row before answering, including after transient refusals and facilitator errors.
- `checkout.session.completed` passes the event subscription id into billing sync. When the list shows no living subscription, the sync reads both that id and the id stored on the account, so an old canceled id does not hide the new one.
- Dashboard copy for `stripe_unreadable` no longer claims that nothing was charged when an open checkout may still exist.
- If another request finished or sent the same signature while Stripe was being read, the answer is that row's.
- The webhook decides the plan from the full list of subscriptions, not from the event. It never writes `free` over a USDC term that is still running. A paid checkout with no account answers 500, so Stripe sends it again.
- A living subscription whose price is not known changes nothing: the webhook answers 500 and logs `billing_price_unknown`. When a price is replaced in Stripe, add the old id to `STRIPE_PRICE_PRO_PREVIOUS` or `STRIPE_PRICE_SCALE_PREVIOUS` (comma separated).
- Log names to watch: `billing_two_subscriptions`, `billing_card_and_usdc`, `billing_price_unknown`.
- Prices, refunds, texts and tables are unchanged.
- Tests: `tests/billing-once.test.ts`, `tests/billing-once.pg.test.ts`, and `scripts/test-mutations-billing-once.mjs`, where every mutation must be killed.
