// ============================================================
// PrepaidSummary、accountIsOwnOperator、getPrepaidSummary、sumActivePrepaidRemaining、PrepaidConsumeResult、consumePrepaidCredits、refundPrepaidCredit、recordPrepaidPurchase を export する。
// 入口: PrepaidSummary、accountIsOwnOperator、getPrepaidSummary、sumActivePrepaidRemaining、PrepaidConsumeResult、consumePrepaidCredits、refundPrepaidCredit、recordPrepaidPurchase。
// ============================================================
import { and, eq, gt, sql } from "drizzle-orm";
import { PREPAID_VALIDITY_DAYS } from "@/lib/billing/plans";
import { getDb } from "./client";
import { apiKeys, prepaidCredits } from "./schema";

export type PrepaidSummary = {
  enabled: true;
  remaining: number;
  nextExpiry: string | null;
};

/** True when this account owner has at least one API key marked owner_relation = self. */
export async function accountIsOwnOperator(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;

  const rows = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.userId, userId), eq(apiKeys.ownerRelation, "self")))
    .limit(1);

  return rows.length > 0;
}

export async function getPrepaidSummary(userId: string): Promise<PrepaidSummary> {
  const db = getDb()!;

  const raw = await db.execute(sql`
    SELECT
      COALESCE(SUM(remaining), 0)::int AS remaining,
      MIN(expires_at) FILTER (WHERE remaining > 0 AND expires_at > now()) AS next_expiry
    FROM prepaid_credits
    WHERE user_id = ${userId}::uuid AND expires_at > now()
  `);

  const row = rowsOf<{ remaining: number; next_expiry: Date | null }>(raw)[0];

  return {
    enabled: true,
    remaining: row?.remaining ?? 0,
    nextExpiry: row?.next_expiry ? new Date(row.next_expiry).toISOString() : null,
  };
}

export async function sumActivePrepaidRemaining(userId: string): Promise<number> {
  const db = getDb()!;

  const rows = await db
    .select({
      total: sql<number>`COALESCE(SUM(${prepaidCredits.remaining}), 0)::int`.as("total"),
    })
    .from(prepaidCredits)
    .where(and(eq(prepaidCredits.userId, userId), gt(prepaidCredits.expiresAt, sql`now()`)));

  return rows[0]?.total ?? 0;
}

function rowsOf<T>(raw: unknown): T[] {
  // neon-http returns { rows }, postgres-js returns the array itself.
  return (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as T[];
}

export type PrepaidConsumeResult =
  | { allowed: true; creditId: string; prepaidRemaining: number }
  | { allowed: false };

export async function consumePrepaidCredits(userId: string, units: number): Promise<PrepaidConsumeResult> {
  const db = getDb()!;

  const updated = await db.execute(sql`
    UPDATE prepaid_credits
    SET remaining = remaining - ${units}
    WHERE id = (
      SELECT id FROM prepaid_credits
      WHERE user_id = ${userId}::uuid
        AND remaining >= ${units}
        AND expires_at > now()
      ORDER BY expires_at ASC
      LIMIT 1
      FOR UPDATE
    )
      AND remaining >= ${units}
      AND expires_at > now()
    RETURNING id, remaining
  `);

  const row = rowsOf<{ id: string; remaining: number }>(updated)[0];

  if (!row) {
    return { allowed: false };
  }

  const total = await sumActivePrepaidRemaining(userId);
  return { allowed: true, creditId: row.id, prepaidRemaining: total };
}

export async function refundPrepaidCredit(creditId: string, units: number): Promise<void> {
  const db = getDb();
  if (!db) return;

  try {
    await db.execute(sql`
      UPDATE prepaid_credits
      SET remaining = remaining + ${units}
      WHERE id = ${creditId}::uuid
        AND expires_at > now()
    `);
  } catch {
    // Best-effort, same contract as refundRateLimit.
  }
}

export async function recordPrepaidPurchase(params: {
  userId: string;
  stripeSessionId: string;
  priceId: string;
  credits: number;
  amountUsdCents: number;
  isOwnAccount: boolean;
  purchasedAt: Date;
}): Promise<boolean> {
  const db = getDb()!;
  const expiresAt = new Date(
    params.purchasedAt.getTime() + PREPAID_VALIDITY_DAYS * 24 * 60 * 60 * 1000,
  );

  // One statement: the Neon HTTP driver used in production has no interactive
  // transactions, and a data-modifying CTE commits the purchase row and its
  // credits together or not at all. ON CONFLICT on stripe_session_id makes a
  // repeated webhook a no-op.
  const raw = await db.execute(sql`
    WITH purchase AS (
      INSERT INTO prepaid_purchases
        (user_id, stripe_session_id, price_id, credits, amount_usd_cents, is_own_account, created_at)
      VALUES (
        ${params.userId}::uuid, ${params.stripeSessionId}, ${params.priceId}, ${params.credits},
        ${params.amountUsdCents}, ${params.isOwnAccount}, ${params.purchasedAt.toISOString()}::timestamptz
      )
      ON CONFLICT (stripe_session_id) DO NOTHING
      RETURNING id, user_id, credits
    )
    INSERT INTO prepaid_credits (user_id, purchase_id, remaining, expires_at)
    SELECT user_id, id, credits, ${expiresAt.toISOString()}::timestamptz FROM purchase
    RETURNING id
  `);
  return rowsOf<{ id: string }>(raw).length > 0;
}