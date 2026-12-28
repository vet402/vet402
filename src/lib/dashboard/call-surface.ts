// The overview first-call panel follows the monthly quota counter.
// consumeRateLimit writes that counter on owner_usage and returns it as
// RateLimitResult.usage. trust_events (retired score lookups) is a different count.

export type DashboardCallSurface = "first-call" | "live-usage";

function drawn(count: number): boolean {
  return Number.isFinite(count) && count > 0;
}

/** `monthlyQuotaUsed` is this period. `recordedQuota` is the sum of stored periods. */
export function dashboardCallSurface(input: {
  monthlyQuotaUsed: number;
  recordedQuota: number;
  /** Calls of the account's keys in api_usage, free daily decisions included. */
  keyedCalls?: number;
}): DashboardCallSurface {
  return drawn(input.monthlyQuotaUsed) || drawn(input.recordedQuota) || drawn(input.keyedCalls ?? 0) ? "live-usage" : "first-call";
}
