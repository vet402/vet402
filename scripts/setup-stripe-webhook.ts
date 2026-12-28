/**
 * Register Stripe webhook for Vouch billing.
 * Usage:
 *   STRIPE_SECRET_KEY=sk_test_... [NEXT_PUBLIC_APP_URL=http://localhost:3000] \
 *     npx tsx scripts/setup-stripe-webhook.ts
 */
import Stripe from "stripe";
import { billingBaseUrl } from "../src/lib/billing/base-url";
import { BILLING_WEBHOOK_EVENTS } from "../src/lib/billing/config-check";

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is required");

  const stripe = new Stripe(key);
  const url = `${billingBaseUrl()}/api/billing/webhook`;

  const existing = await stripe.webhookEndpoints.list({ limit: 100 });
  const match = existing.data.find((endpoint) => endpoint.url === url);
  if (match) {
    console.log(JSON.stringify({
      ok: true,
      existing: true,
      url: match.url,
      note: "STRIPE_WEBHOOK_SECRET cannot be retrieved for existing endpoints; create a new one in Dashboard if missing.",
    }, null, 2));
    return;
  }

  const endpoint = await stripe.webhookEndpoints.create({
    url,
    enabled_events: [...BILLING_WEBHOOK_EVENTS],
    description: "Vouch billing (agent-trust)",
  });

  console.log(JSON.stringify({
    ok: true,
    url: endpoint.url,
    STRIPE_WEBHOOK_SECRET: endpoint.secret,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});