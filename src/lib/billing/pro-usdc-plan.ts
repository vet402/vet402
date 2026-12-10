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

/** validBefore may be at most this far after "now" when the payment is accepted (seconds). */
export const PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC = 3600;
/**
 * validBefore − validAfter may be at most this long (seconds).
 * USDC refuses to run the authorization outside (validAfter, validBefore), so the
 * recovery scan reads exactly that window and nothing outside it can hold the payment.
 * Base makes a block every 0.2 s since 2026-11-05 18:00 UTC (block 53,556,128), so the
 * longest window is about 18,000 blocks. The x402 reference client signs 720 s
 * (validAfter now−600, validBefore now+maxTimeoutSeconds 120).
 */
export const PRO_USDC_MAX_WINDOW_SEC = 3600;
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

/**
 * True when checkout must refuse because the account is already on `want`.
 * A USDC term (pro_until set, no Stripe subscription) may start a Stripe
 * subscription of the same plan name. A comped Pro (plan pro, no clock, no
 * Stripe subscription) stays blocked, as does an account that already has
 * that Stripe plan.
 */
export function samePlanCheckoutBlocked(input: {
  plan: string;
  want: string;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
}): boolean {
  if (input.plan !== input.want) return false;
  if (input.want === "pro" && input.proUntil && !input.stripeSubscriptionId) return false;
  return true;
}
