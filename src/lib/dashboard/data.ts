// ============================================================
// getDashboardOverview、getUsageHistory、getTrustEventLogs を export する。
// 入口: getDashboardOverview、getUsageHistory、getTrustEventLogs。
// ============================================================
import { and, count, desc, eq, sql, sum } from "drizzle-orm";
import { dashboardQuotaNotice } from "@/lib/api/quota-notice";
import { prepaidConfigured } from "@/lib/billing/plans";
import { sumActivePrepaidRemaining } from "@/lib/db/prepaid";
import { getPlanLimit } from "@/lib/api/auth";
import { planEnforcedForKey } from "@/lib/billing/enforced-plan";
import { currentUsagePeriod } from "@/lib/api/rate-limit";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { getDb } from "@/lib/db/client";
import { apiKeys, apiUsage, ownerUsage, trustEvents } from "@/lib/db/schema";
import { countX402PaymentsForApiKey } from "@/lib/db/x402-payments";

export async function getDashboardOverview(apiKeyId: string) {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");

  const period = currentUsagePeriod();
  const userId = await ensureOwnerUserId(apiKeyId);

  const [key, ownerUsageRows, recentEvents, settlementAttestations, keyedCallRows] = await Promise.all([
    db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        plan: apiKeys.plan,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        ownerRelation: apiKeys.ownerRelation,
      })
      .from(apiKeys)
      .where(eq(apiKeys.id, apiKeyId))
      .limit(1),
    db
      .select({ count: ownerUsage.count })
      .from(ownerUsage)
      .where(and(eq(ownerUsage.userId, userId), eq(ownerUsage.period, period)))
      .limit(1),
    db
      .select({ value: count() })
      .from(trustEvents)
      .where(eq(trustEvents.apiKeyId, apiKeyId)),
    countX402PaymentsForApiKey(apiKeyId),
    db
      .select({ value: sum(apiUsage.count) })
      .from(apiUsage)
      .innerJoin(apiKeys, eq(apiKeys.id, apiUsage.apiKeyId))
      .where(eq(apiKeys.userId, userId)),
  ]);

  const plan = await planEnforcedForKey(key[0]?.plan ?? "free", userId);
  const usage = ownerUsageRows[0]?.count ?? 0;
  const limit = getPlanLimit(plan);

  const usageHistory = await getUsageHistory(userId, 12);

  const row = key[0];
  let prepaidRemaining: number | null = 0;
  if (prepaidConfigured()) {
    try {
      prepaidRemaining = await sumActivePrepaidRemaining(userId);
    } catch {
      prepaidRemaining = null;
    }
  }
  const ownerRelation = row?.ownerRelation ?? null;
  return {
    apiKey: row
      ? { id: row.id, name: row.name, plan, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt }
      : null,
    plan,
    usage: { period, count: usage, limit, remaining: Math.max(0, limit - usage) },
    // 2026-12-16: 無料の鍵（self を除く）が今月 80% 以上なら、Pro（USDC）の案内（quota-notice.ts）。
    quotaNotice: dashboardQuotaNotice({ plan, used: usage, limit, ownerRelation, prepaidRemaining }),
    usageHistory,
    // 2026-12-28: 1 日の無料枠で答えた decision は owner_usage に出ないので、呼び出しの有無は api_usage で見る。
    keyedCalls: Number(keyedCallRows[0]?.value ?? 0),
    totalQueries: recentEvents[0]?.value ?? 0,
    settlementAttestations,
  };
}

/**
 * Monthly quota-usage trend (B6, 2026-08-15). owner_usage already carries one
 * row per (account, calendar month) — real billing-period totals, not a
 * synthesized daily curve. A month absent from the table is simply not in
 * the returned array (an account that started this month has one point, not
 * eleven zeros).
 */
export async function getUsageHistory(
  userId: string,
  months = 12,
): Promise<{ period: string; count: number }[]> {
  const db = getDb();
  if (!db) return [];

  const rows = await db
    .select({ period: ownerUsage.period, count: ownerUsage.count })
    .from(ownerUsage)
    .where(eq(ownerUsage.userId, userId))
    .orderBy(desc(ownerUsage.period))
    .limit(months);

  return rows.reverse();
}

export async function getTrustEventLogs(apiKeyId: string, limit = 50) {
  const db = getDb();
  if (!db) return [];

  return db
    .select({
      id: trustEvents.id,
      agentId: trustEvents.agentId,
      wallet: trustEvents.wallet,
      trustScore: trustEvents.trustScore,
      recommendation: trustEvents.recommendation,
      createdAt: trustEvents.createdAt,
      // "payee_score" for buyer-side queries (persistPayeeScoreResult);
      // NULL for seller-side agent/wallet queries and all legacy rows.
      kind: sql<string | null>`${trustEvents.signals}->>'kind'`,
    })
    .from(trustEvents)
    .where(eq(trustEvents.apiKeyId, apiKeyId))
    .orderBy(desc(trustEvents.createdAt), desc(trustEvents.id))
    .limit(limit);
}
