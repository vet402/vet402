// ============================================================
// 週の口の売り手枠。表が無いときは null（0 と混ぜない）。
// 入口: loadSellerPlanWeek。呼び手: weekly-pro-meter の loadWeeklyPro。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { vet402OwnPayerAddressesBase } from "@/lib/kpi/own-payers";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

import { SELLER_PLAN_ROUTE } from "./seller-plan-terms";

type Exec = { execute(q: SQL): Promise<unknown> };
type AppDb = NonNullable<ReturnType<typeof getDb>>;

export type SellerPlanWeekRows = {
  payments: { isOwnWallet: boolean; ownKey: boolean; amountAtomic: string; payer: string | null }[];
  active: { own: boolean }[];
};

/** 有効な付与の host ごとの own 判定（週次メータと同じ payer × route の JOIN）。 */
export type SellerPlanActiveGrantClass = {
  own: boolean;
  /** seller_plan の台帳行が 1 件でも紐づく（無い試験付与などは false）。 */
  hasSellerPlanLedger: boolean;
};

/**
 * 支払いの時に is_own_wallet を付け損ねた自社の払い手（VET402_KPI_EXTRA_OWN_PAYERS など）を、読む時にも自社に数える。
 * 2026-12-22: オーナーの財布で払った最初の売り手枠が、外部の1件として週の表に出た（特命の検収）。
 */
function ownPayerSql(payerCol: SQL): SQL {
  const own = [...vet402OwnPayerAddressesBase()];
  if (own.length === 0) return sql`false`;
  return sql`lower(${payerCol}) IN (${sql.join(own.map((a) => sql`${a.toLowerCase()}`), sql`, `)})`;
}

function isOwnPayer(payer: string | null): boolean {
  return payer !== null && vet402OwnPayerAddressesBase().has(payer.toLowerCase());
}

function isTrue(v: unknown): boolean {
  return v === true || v === "t" || v === "true";
}

async function grantsTablePresent(db: Exec): Promise<boolean> {
  const rows = rowsOf<{ present: string | null }>(
    await db.execute(sql`SELECT to_regclass('public.seller_plan_grants')::text AS present`),
  );
  return Boolean(rows[0]?.present);
}

/** 枠の期限内 host の own / 台帳の有無（loadSellerPlanWeek の active と同じ式）。 */
export async function loadActiveSellerPlanGrantClasses(
  db: Exec,
  planHosts: ReadonlySet<string>,
): Promise<Map<string, SellerPlanActiveGrantClass>> {
  if (planHosts.size === 0) return new Map();
  const hosts = [...planHosts];
  try {
    const rows = rowsOf<{ host: string; own: boolean; has_seller_plan_ledger: boolean }>(
      await db.execute(sql`
        SELECT lower(g.host) AS host,
               bool_or(COALESCE(p.is_own_wallet, false) OR ${ownPayerSql(sql`g.payer`)}) AS own,
               bool_or(p.tx IS NOT NULL) AS has_seller_plan_ledger
        FROM seller_plan_grants g
        LEFT JOIN x402_overage_payments p
          ON p.payer = g.payer AND p.route = ${SELLER_PLAN_ROUTE}
        WHERE g.period_end > now()
          AND lower(g.host) IN (${sql.join(
            hosts.map((h) => sql`${h}`),
            sql`, `,
          )})
        GROUP BY g.host
      `),
    );
    const out = new Map<string, SellerPlanActiveGrantClass>();
    for (const row of rows) {
      out.set(row.host.toLowerCase(), {
        own: isTrue(row.own),
        hasSellerPlanLedger: isTrue(row.has_seller_plan_ledger),
      });
    }
    return out;
  } catch (error) {
    if (isMissingSchemaError(error)) return new Map();
    throw error;
  }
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
        SELECT bool_or(COALESCE(p.is_own_wallet, false) OR ${ownPayerSql(sql`g.payer`)}) AS own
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
        isOwnWallet: isTrue(row.is_own_wallet) || isOwnPayer(row.payer),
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
