// ============================================================
// RateLimitSource、RateLimitResult、currentUsagePeriod、secondsUntilNextMonth、consumeRateLimit、consumeDailyFreeRateLimit、refundRateLimit、rateLimitHeaders を export する。
// 入口: RateLimitSource、RateLimitResult、currentUsagePeriod、secondsUntilNextMonth、consumeRateLimit、consumeDailyFreeRateLimit、refundRateLimit、rateLimitHeaders。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { prepaidConfigured } from "@/lib/billing/plans";
import { isProduction } from "@/lib/config/env";
import { getPlanLimit } from "./auth";
import { getApiKeyById } from "@/lib/db/api-keys";
import { getDb } from "@/lib/db/client";
import { consumePrepaidCredits, refundPrepaidCredit } from "@/lib/db/prepaid";
import { apiUsage, ownerUsage } from "@/lib/db/schema";
import { refundKeyedDailyFreeSlot, tryConsumeKeyedDailyFreeSlot } from "@/lib/keyless-daily/usage";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

/** daily_free: 鍵ごとの 1 日の無料枠（decision の 2 つの口だけ・2026-12-28）。月の枠（owner_usage）は動かない。 */
export type RateLimitSource = "monthly" | "prepaid" | "daily_free";

export type RateLimitResult = {
  allowed: boolean;
  usage: number;
  limit: number;
  retryAfter?: number;
  source?: RateLimitSource;
  prepaidRemaining?: number;
  prepaidCreditId?: string;
  /** source が daily_free の時、使った UTC の日（戻す時に使う）。 */
  freeDay?: string;
};

const memoryOwnerUsage = new Map<string, { period: string; count: number }>();

export function currentUsagePeriod(): string {
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}-${month}`;
}

export function secondsUntilNextMonth(): number {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

export async function consumeRateLimit(
  apiKeyId: string,
  plan: string,
  units = 1,
): Promise<RateLimitResult> {
  const limit = getPlanLimit(plan);
  const period = currentUsagePeriod();

  if (units > limit) {
    return {
      allowed: false,
      usage: 0,
      limit,
      retryAfter: secondsUntilNextMonth(),
    };
  }

  const db = getDb();
  if (!db) {
    if (isProduction()) {
      return {
        allowed: false,
        usage: 0,
        limit,
        retryAfter: secondsUntilNextMonth(),
      };
    }
    return consumeMemoryOwnerRateLimit(apiKeyId, period, limit, units);
  }

  if (apiKeyId === "dev") {
    return consumeMemoryOwnerRateLimit(apiKeyId, period, limit, units);
  }

  const key = await getApiKeyById(apiKeyId);
  const userId = key?.userId ?? apiKeyId;

  const ownerResult = await consumeOwnerRateLimitDb(userId, period, limit, units);
  if (!ownerResult.allowed) {
    // Packs start only once the monthly quota is fully spent. A multi-unit call
    // that would straddle the boundary is refused as before, so the monthly
    // quota is always used first.
    if (!prepaidConfigured() || ownerResult.usage < limit) {
      return ownerResult;
    }
    const prepaid = await consumePrepaidCredits(userId, units);
    if (!prepaid.allowed) {
      return ownerResult;
    }
    await db
      .insert(apiUsage)
      .values({ apiKeyId, period, count: units })
      .onConflictDoUpdate({
        target: [apiUsage.apiKeyId, apiUsage.period],
        set: { count: sql`${apiUsage.count} + ${units}` },
      });
    return {
      allowed: true,
      usage: ownerResult.usage,
      limit,
      source: "prepaid",
      prepaidRemaining: prepaid.prepaidRemaining,
      prepaidCreditId: prepaid.creditId,
    };
  }

  await db
    .insert(apiUsage)
    .values({ apiKeyId, period, count: units })
    .onConflictDoUpdate({
      target: [apiUsage.apiKeyId, apiUsage.period],
      set: { count: sql`${apiUsage.count} + ${units}` },
    });

  return { ...ownerResult, source: "monthly" };
}

/**
 * 鍵ごとの 1 日の無料枠で答える 1 回（2026-12-28）。使えなければ null（呼び手は consumeRateLimit で月の枠から引く）。
 * 鍵ごとの呼び出しの回数（api_usage。gate2 の集計が読む）は今までどおり 1 足し、月の枠（owner_usage）は読むだけ。
 * 枠を使った後の読み書きが落ちたら枠を戻して null。月の枠の側が今までどおり 503 を決める。
 */
export async function consumeDailyFreeRateLimit(apiKeyId: string, plan: string): Promise<RateLimitResult | null> {
  const freeDay = await tryConsumeKeyedDailyFreeSlot(apiKeyId);
  if (freeDay === null) return null;
  const limit = getPlanLimit(plan);
  const period = currentUsagePeriod();
  const db = getDb();
  if (!db) return null;
  try {
    if (apiKeyId === "dev") {
      const memory = memoryOwnerUsage.get(`${apiKeyId}:${period}`);
      return { allowed: true, usage: memory?.count ?? 0, limit, source: "daily_free", freeDay };
    }
    const userId = (await getApiKeyById(apiKeyId))?.userId ?? apiKeyId;
    const current = await db
      .select({ count: ownerUsage.count })
      .from(ownerUsage)
      .where(and(eq(ownerUsage.userId, userId), eq(ownerUsage.period, period)))
      .limit(1);
    await db
      .insert(apiUsage)
      .values({ apiKeyId, period, count: 1 })
      .onConflictDoUpdate({
        target: [apiUsage.apiKeyId, apiUsage.period],
        set: { count: sql`${apiUsage.count} + 1` },
      });
    return { allowed: true, usage: current[0]?.count ?? 0, limit, source: "daily_free", freeDay };
  } catch (error) {
    logAndSwallowSafe("rate_limit.daily_free")(error);
    await refundKeyedDailyFreeSlot(apiKeyId, freeDay);
    return null;
  }
}

async function consumeOwnerRateLimitDb(
  userId: string,
  period: string,
  limit: number,
  units: number,
): Promise<RateLimitResult> {
  const db = getDb()!;

  const updated = await db
    .insert(ownerUsage)
    .values({ userId, period, count: units })
    .onConflictDoUpdate({
      target: [ownerUsage.userId, ownerUsage.period],
      set: { count: sql`${ownerUsage.count} + ${units}` },
      setWhere: sql`${ownerUsage.count} + ${units} <= ${limit}`,
    })
    .returning();

  if (updated[0]) {
    return { allowed: true, usage: updated[0].count, limit };
  }

  const current = await db
    .select({ count: ownerUsage.count })
    .from(ownerUsage)
    .where(and(eq(ownerUsage.userId, userId), eq(ownerUsage.period, period)))
    .limit(1);

  return {
    allowed: false,
    usage: current[0]?.count ?? 0,
    limit,
    retryAfter: secondsUntilNextMonth(),
  };
}

function consumeMemoryOwnerRateLimit(
  userId: string,
  period: string,
  limit: number,
  units: number,
): RateLimitResult {
  const key = `${userId}:${period}`;
  const existing = memoryOwnerUsage.get(key);
  const current = existing?.period === period ? existing.count : 0;

  if (current + units > limit) {
    return {
      allowed: false,
      usage: current,
      limit,
      retryAfter: secondsUntilNextMonth(),
    };
  }

  const nextCount = current + units;
  memoryOwnerUsage.set(key, { period, count: nextCount });
  return { allowed: true, usage: nextCount, limit };
}

/** consumeMemoryOwnerRateLimit と同じ鍵。DB を使わない枠（dev 鍵・DB 無し）の返却。 */
function refundMemoryOwnerRateLimit(userId: string, period: string, units: number): void {
  const key = `${userId}:${period}`;
  const existing = memoryOwnerUsage.get(key);
  if (!existing || existing.period !== period) return;
  memoryOwnerUsage.set(key, { period, count: Math.max(0, existing.count - units) });
}

// 2026-08-15 (audit): applyRateLimit() consumes quota BEFORE the caller
// attempts the actual scoring/lookup work, so a downstream failure (RPC/DB
// outage) still spent the caller's unit on a request that returned 503, not
// an answer. Best-effort credit-back for exactly that case: called only from
// the `catch` branch of a scoring route, after a reservation already
// succeeded. Never throws — a failure to refund must not turn an upstream
// outage into a second, unrelated 500. GREATEST(...,0) means an unlucky
// interleaving with a concurrent request can only under-refund (leave a
// caller very slightly short), never push the counter negative or over
// credit past what was actually reserved this period.
export async function refundRateLimit(
  apiKeyId: string,
  plan: string,
  units = 1,
  source?: RateLimitSource,
  prepaidCreditId?: string,
  freeDay?: string,
): Promise<void> {
  const period = currentUsagePeriod();
  const db = getDb();
  // 1 日の無料枠で答えた回は、その枠と回数だけを戻す（月の枠は引いていないので戻さない）。
  if (source === "daily_free") {
    if (freeDay) await refundKeyedDailyFreeSlot(apiKeyId, freeDay);
    if (apiKeyId === "dev" || !db) return;
    try {
      await db
        .update(apiUsage)
        .set({ count: sql`greatest(${apiUsage.count} - ${units}, 0)` })
        .where(and(eq(apiUsage.apiKeyId, apiKeyId), eq(apiUsage.period, period)));
    } catch {
      // Best-effort, same as below.
    }
    return;
  }
  // dev 鍵と DB 無しは consume がメモリなので、ここで戻さないと 404 も network_unmatched も枠が残る。
  // 減算は最初の await より前（呼び手は refund を待たない）。
  if (apiKeyId === "dev" || !db) {
    if (apiKeyId === "dev" || !isProduction()) refundMemoryOwnerRateLimit(apiKeyId, period, units);
    return;
  }

  try {
    const key = await getApiKeyById(apiKeyId);
    const userId = key?.userId ?? apiKeyId;

    if (source === "prepaid" && prepaidCreditId) {
      await refundPrepaidCredit(prepaidCreditId, units);
      await db
        .update(apiUsage)
        .set({ count: sql`greatest(${apiUsage.count} - ${units}, 0)` })
        .where(and(eq(apiUsage.apiKeyId, apiKeyId), eq(apiUsage.period, period)));
      return;
    }

    await db
      .update(ownerUsage)
      .set({ count: sql`greatest(${ownerUsage.count} - ${units}, 0)` })
      .where(and(eq(ownerUsage.userId, userId), eq(ownerUsage.period, period)));

    await db
      .update(apiUsage)
      .set({ count: sql`greatest(${apiUsage.count} - ${units}, 0)` })
      .where(and(eq(apiUsage.apiKeyId, apiKeyId), eq(apiUsage.period, period)));
  } catch {
    // Best-effort: the caller is already reporting the original failure.
  }
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const remaining = Math.max(0, result.limit - result.usage);
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Used": String(result.usage),
    "X-RateLimit-Remaining": String(remaining),
  };
  if (result.source === "prepaid" && result.prepaidRemaining !== undefined) {
    headers["X-Prepaid-Remaining"] = String(result.prepaidRemaining);
  }
  return headers;
}
