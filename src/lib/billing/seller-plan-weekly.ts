// ============================================================
// 週の口の売り手枠。表が無いときは null（0 と混ぜない）。
// 入口: loadSellerPlanWeek。呼び手: weekly-pro-meter の loadWeeklyPro。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

import { SELLER_PLAN_ROUTE } from "./seller-plan-terms";

type Exec = { execute(q: SQL): Promise<unknown> };
type AppDb = NonNullable<ReturnType<typeof getDb>>;

export type SellerPlanWeekRows = {
  payments: { isOwnWallet: boolean; ownKey: boolean; amountAtomic: string; payer: string | null }[];
  active: { own: boolean }[];
};

function isTrue(v: unknown): boolean {
  return v === true || v === "t" || v === "true";
}

async function grantsTablePresent(db: Exec): Promise<boolean> {
  const rows = rowsOf<{ present: string | null }>(
    await db.execute(sql`SELECT to_regclass('public.seller_plan_grants')::text AS present`),
  );
  return Boolean(rows[0]?.present);
}

export async function loadSellerPlanWeek(db: AppDb, weekStart: string, weekEnd: string): Promise<SellerPlanWeekRows | null> {
  if (!(await grantsTablePresent(db))) return null;
  try {
    const payments = rowsOf<{ is_own_wallet: boolean; amount_atomic: string; payer: string | null }>(
      await db.execute(sql`
        SELECT is_own_wallet, amount_atomic, payer
        FROM x402_overage_payments
        WHERE route = ${SELLER_PLAN_ROUTE}
          AND settled_at >= (${weekStart}::date::timestamp AT TIME ZONE 'UTC')
          AND settled_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
      `),
    );
    const active = rowsOf<{ own: boolean }>(
      await db.execute(sql`
        SELECT bool_or(COALESCE(p.is_own_wallet, false)) AS own
        FROM seller_plan_grants g
        LEFT JOIN x402_overage_payments p
          ON p.payer = g.payer AND p.route = ${SELLER_PLAN_ROUTE}
        WHERE g.granted_at < (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
          AND g.period_end > (${weekEnd}::date::timestamp AT TIME ZONE 'UTC')
        GROUP BY g.host
      `),
    );
    return {
      payments: payments.map((row) => ({
        isOwnWallet: isTrue(row.is_own_wallet),
        ownKey: false,
        amountAtomic: String(row.amount_atomic),
        payer: row.payer,
      })),
      active: active.map((row) => ({ own: isTrue(row.own) })),
    };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}
