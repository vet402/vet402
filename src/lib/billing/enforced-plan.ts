// ============================================================
// planEnforcedForKey、plansEnforcedForKeys を export する。
// 入口: planEnforcedForKey、plansEnforcedForKeys。
// ============================================================
import { readAccountPlanClock } from "@/lib/db/accounts";
import { effectivePlanForKey } from "@/lib/billing/pro-usdc-plan";

/**
 * Plan a request is allowed to act as.
 * The stored api_keys.plan is not written back to free: a second UPDATE races
 * the grant (one statement sets pro_until and plan together) and a missed
 * UPDATE leaves an expired key on pro. The clock is read here instead.
 * Scale, a Stripe subscription, and comped Pro (no clock) stay as stored.
 */
export async function planEnforcedForKey(keyPlan: string, ownerId: string, now: Date = new Date()): Promise<string> {
  const [plan] = await plansEnforcedForKeys(ownerId, [keyPlan], now);
  return plan ?? "free";
}

/** One clock read, then the same judgment as planEnforcedForKey for each stored key plan. */
export async function plansEnforcedForKeys(
  ownerId: string,
  keyPlans: readonly string[],
  now: Date = new Date(),
): Promise<string[]> {
  const clock = await readAccountPlanClock(ownerId);
  return keyPlans.map((keyPlan) =>
    effectivePlanForKey({
      keyPlan,
      proUntil: clock?.proUntil ?? null,
      stripeSubscriptionId: clock?.stripeSubscriptionId ?? null,
      now,
    }),
  );
}
