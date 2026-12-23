// ============================================================
// PRO_USDC_PRICE_ATOMIC、PRO_USDC_PERIOD_DAYS、PRO_USDC_PATH、PRO_USDC_ROUTE、PRO_USDC_PAY_TO、PRO_USDC_NETWORK、PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC、PRO_USDC_MAX_WINDOW_SEC、ほか 17 個 を export する。
// 入口: PRO_USDC_PRICE_ATOMIC、PRO_USDC_PERIOD_DAYS、PRO_USDC_PATH、PRO_USDC_ROUTE、PRO_USDC_PAY_TO、PRO_USDC_NETWORK、PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC、PRO_USDC_MAX_WINDOW_SEC、PRO_USDC_CONFIRM_SEC、PRO_USDC_MAX_SWEEP_ROWS、PRO_USDC_DEADLINE_MS、PRO_USDC_FACILITATOR_MS、ほか 13 個。
// ============================================================
import { RWA_PAY_TO } from "../../../packages/rwa/addresses";

/** 49 USDC on Base (6 decimals). Fixed. Not an environment variable. */
export const PRO_USDC_PRICE_ATOMIC = "49000000";
export const PRO_USDC_PERIOD_DAYS = 30;
export const PRO_USDC_PATH = "/api/v1/billing/pro/usdc";
/** x402_overage_payments.route and the weekly count. */
export const PRO_USDC_ROUTE = "pro:usdc-30d";
/** Same receiver as paid/check (2026-12-08 owner decision). */
export const PRO_USDC_PAY_TO = RWA_PAY_TO;
/** Network of every Pro USDC authorization (part of its identity). */
export const PRO_USDC_NETWORK = "eip155:8453";

/**
 * maxTimeoutSeconds of the plan 402s (seller plan, Pro, key-less Pro). A person signs these, and the standard client
 * sets validBefore = now + maxTimeoutSeconds before the wallet shows its screen, so this is the time to read that
 * screen. 15 minutes. It stays inside PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC. The CDP facilitator's public discovery
 * list carries Base "exact" listings at 900, 3600 and longer that are paid daily (read 2026-12-23), and
 * @x402/evm's facilitator checks only a lower bound (validBefore >= now + 6).
 */
export const PLAN_MAX_TIMEOUT_SEC = 900;
/**
 * Seconds a plan signature must still have when it arrives: verify (at most 15 s), settle (at most 15 s) and the
 * 6 s the facilitator itself keeps before validBefore. Below this the settle could be sent too late.
 */
export const PLAN_MIN_VALIDITY_SEC = 36;

/** validBefore may be at most this far after "now" when the payment is accepted (seconds). */
export const PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC = 3600;
/**
 * validBefore − max(validAfter, now) may be at most this long (seconds), and the recovery scan
 * starts no earlier than validBefore − this. USDC refuses to run the authorization outside
 * (validAfter, validBefore). The standard x402 client (@x402/evm 2.27–2.30) signs validAfter "0"
 * and validBefore now+maxTimeoutSeconds (PLAN_MAX_TIMEOUT_SEC), so the window is measured from now, not from 0.
 * Base makes a block every 0.2 s since 2026-11-05 18:00 UTC (block 53,556,128), so the
 * longest scan is about 18,000 blocks.
 */
export const PRO_USDC_MAX_WINDOW_SEC = 3600;
/**
 * Slack (seconds) below validBefore − PRO_USDC_MAX_WINDOW_SEC where the recovery scan starts.
 * The handlers check validBefore ≤ now + 3600 on the server clock, and USDC checks block.timestamp.
 * When the server clock runs ahead of the chain, a signature at exactly that limit can be used in a
 * block stamped before validBefore − 3600; this slack keeps such a use inside the range.
 */
export const PRO_USDC_RANGE_CLOCK_SLACK_SEC = 120;
/** Chain time that must pass after validBefore before an unused authorization is called failed. */
export const PRO_USDC_CONFIRM_SEC = 60;

/** Open rows resolved on chain by one unsigned request without a signature. */
export const PRO_USDC_MAX_SWEEP_ROWS = 3;

/** The whole request stays inside the route maxDuration of 60 s. */
export const PRO_USDC_DEADLINE_MS = 55_000;
/** settlePayment gives the facilitator at most 15 s (src/lib/x402/cdp-facilitator.ts). */
export const PRO_USDC_FACILITATOR_MS = 15_000;
/** Kept after settle for the purchase writes, the grant and the signed answer. */
export const PRO_USDC_AFTER_SETTLE_MS = 5_000;
/** Settle is not started after this point of the request. */
export const PRO_USDC_SETTLE_START_BY_MS =
  PRO_USDC_DEADLINE_MS - PRO_USDC_FACILITATOR_MS - PRO_USDC_AFTER_SETTLE_MS;

/**
 * One EIP-3009 authorization, in the only form that is stored, compared and searched:
 * network, payer (from) and nonce, lowercase. Two headers that differ only in letter
 * case are the same authorization on chain, so they are the same purchase here.
 */
export type ProAuthorizationId = { network: string; payer: `0x${string}`; nonce: `0x${string}` };

export function proAuthorizationId(network: string, from: unknown, nonce: unknown): ProAuthorizationId | null {
  if (typeof from !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(from)) return null;
  if (typeof nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(nonce)) return null;
  return {
    network,
    payer: from.toLowerCase() as `0x${string}`,
    nonce: nonce.toLowerCase() as `0x${string}`,
  };
}

/**
 * Plan the key should be treated as, given the USDC clock.
 * A Stripe subscription (stripeSubscriptionId set) keeps its stored plan when the clock has run out.
 * Scale is never rewritten from this clock. A null proUntil means the stored plan is not a USDC term.
 */
export function effectivePlanForKey(input: {
  keyPlan: string;
  proUntil: Date | null;
  stripeSubscriptionId: string | null;
  now: Date;
}): string {
  if (input.keyPlan === "scale") return "scale";
  if (input.proUntil && input.proUntil.getTime() > input.now.getTime()) return "pro";
  if (
    input.keyPlan === "pro" &&
    input.proUntil &&
    input.proUntil.getTime() <= input.now.getTime() &&
    !input.stripeSubscriptionId
  ) {
    return "free";
  }
  if (input.keyPlan === "pro") return "pro";
  return "free";
}

/** How to pay 49 USDC on Base. Same fields on every plan_upgrade_required that tells the caller to pay. */
export function proUsdcPayFields(): {
  x402_url: string;
  x402_network: string;
  x402_amount: string;
  x402_pay_to: string;
} {
  return {
    x402_url: PRO_USDC_PATH,
    x402_network: PRO_USDC_NETWORK,
    x402_amount: PRO_USDC_PRICE_ATOMIC,
    x402_pay_to: PRO_USDC_PAY_TO,
  };
}

export const USDC_TERM_ACTIVE_DETAIL =
  "USDC Pro is still active. Starting a Stripe subscription now would charge you again before that term ends.";

export const STRIPE_PRO_ACTIVE_DETAIL =
  "Stripe Pro is still active. You can switch to USDC after the next billing date, so this term is not charged twice.";

/** A Stripe subscription id. Null and "" are no subscription. There is no next-invoice column on the account. */
export function hasStripeSubscription(stripeSubscriptionId: string | null | undefined): boolean {
  return typeof stripeSubscriptionId === "string" && stripeSubscriptionId.length > 0;
}

/**
 * Counterpart of checkout's usdc_term_active. Scale stays already_on_plan.
 * A non-empty stripe_subscription_id is an active subscription: the webhook
 * clears the id when Stripe reports the subscription canceled.
 */
export function usdcBlockedByStripePro(account: { plan: string; stripeSubscriptionId: string | null }): boolean {
  if (account.plan === "scale") return false;
  return hasStripeSubscription(account.stripeSubscriptionId);
}

export type CheckoutPlanDecision =
  | { ok: true }
  | { ok: false; status: 400; error: "already_on_plan" }
  | { ok: false; status: 409; error: "usdc_term_active"; detail: string };

/**
 * Whether Stripe checkout may start.
 * An expired USDC term is free (effectivePlanForKey), so checkout proceeds.
 * A USDC term that has not ended is refused with a reason: Stripe would charge
 * again before that term ends. Comped Pro, Scale, and an account already on
 * the requested plan stay already_on_plan. A Stripe subscription that is a
 * different plan is not refused here; the route changes it in place.
 */
export function checkoutPlanDecision(input: {
  plan: string;
  want: string;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
  now: Date;
}): CheckoutPlanDecision {
  const usdcStillActive =
    input.proUntil !== null &&
    input.proUntil.getTime() > input.now.getTime() &&
    !input.stripeSubscriptionId;
  if (usdcStillActive) {
    return { ok: false, status: 409, error: "usdc_term_active", detail: USDC_TERM_ACTIVE_DETAIL };
  }
  const effective = effectivePlanForKey({
    keyPlan: input.plan,
    proUntil: input.proUntil,
    stripeSubscriptionId: input.stripeSubscriptionId,
    now: input.now,
  });
  if (effective === input.want) return { ok: false, status: 400, error: "already_on_plan" };
  return { ok: true };
}

/**
 * True when checkout must not start a new Stripe session.
 * Expired USDC is not blocked. An in-term USDC purchase is blocked, as is
 * comped Pro and an account already on `want`.
 */
export function samePlanCheckoutBlocked(input: {
  plan: string;
  want: string;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
  now?: Date;
}): boolean {
  return !checkoutPlanDecision({ ...input, now: input.now ?? new Date() }).ok;
}
