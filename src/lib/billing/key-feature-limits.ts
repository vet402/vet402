/**
 * Per-key feature caps enforced by the API. Public pricing and legal copy read
 * plan limits from BILLING_PLANS so digits cannot drift from enforcement.
 */
export {
  BILLING_PLANS,
  webhookLimitFor,
  watchlistLimitFor,
  type BillingPlanId,
} from "@/lib/billing/plans";

/** Observatory payee-wallet claims per API key (GET/POST /api/v1/observatory/watch). */
export const MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY = 20;