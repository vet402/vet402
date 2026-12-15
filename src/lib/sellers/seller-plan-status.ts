// ============================================================
// 売り手枠の頁が出す、host ごとの状態（段・受取の区分・買えるか・枠の期限）。表示のために読むだけ。
// 入口: readSellerPlanHostStatus。呼び手: /sellers/plan?host= と /sellers/<host>。
// 注意: 段は 402 と同じ readHostReceipt → sellerPlanTierForReceipt。買えるかは 402 の関門（seller-plan-pg の listed）と
// 同じ式 sellerPlanBuyableListingWhere・同じ上限 MAX_PER_PURCHASE_UNITS。支払いのモジュールは読まない。
// 読めないものは null にして、頁を壊さない（何も出さない）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import { sellerPlanBuyableListingWhere } from "@/lib/observatory/seller-plan-retest-waitlist";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { parseSellerHostParam, sellerHostResourceKeyWhere } from "./host";
import { readSellerPlanOffer, type SellerPlanOffer } from "./seller-plan-offer";

export { sellerPlanBracketLabel, sellerPlanPriceLabel } from "./seller-plan-labels";

type Exec = { execute(q: SQL): Promise<unknown> };

/** yes: 払える。no_listing: 目録に無い。not_buyable: 目録にあるが測り直しで買える listing が無い。 */
export type SellerPlanBuyable = "yes" | "no_listing" | "not_buyable";

export type SellerPlanHostStatus = {
  host: string;
  /** 402 と同じ段。受取が読めないときは null。 */
  offer: SellerPlanOffer | null;
  /** 読めないときは null（払う口の出し分けをしない）。 */
  buyable: SellerPlanBuyable | null;
  /** 有効な枠の終わり（YYYY-MM-DD HH:MM, UTC）。枠が無い・表が無い・読めないときは null。 */
  activeUntil: string | null;
};

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

function isTrue(v: unknown): boolean {
  return v === true || v === "t" || v === "true";
}

/** 402 の関門（listed）と同じ式・同じ上限。目録に1件も無いのか、買えるものが無いのかも分ける。 */
export async function readSellerPlanBuyable(db: Exec, host: string): Promise<SellerPlanBuyable> {
  const row = rowsOf<{ buyable: unknown; listed: unknown }>(
    await db.execute(sql`
      SELECT
        EXISTS (SELECT 1 FROM x402_endpoints e WHERE ${sellerPlanBuyableListingWhere(host, MAX_PER_PURCHASE_UNITS)}) AS buyable,
        EXISTS (
          SELECT 1 FROM x402_endpoints e
          WHERE ${notSellerRetestRequestSourceSql()} AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
        ) AS listed
    `),
  )[0];
  if (isTrue(row?.buyable)) return "yes";
  return isTrue(row?.listed) ? "not_buyable" : "no_listing";
}

/** 期限の中の枠の終わり（UTC の日付と時刻・分まで）。表が無いときは null。 */
export async function readSellerPlanActiveUntil(db: Exec, host: string): Promise<string | null> {
  try {
    const row = rowsOf<{ ends_on: string | null }>(
      await db.execute(sql`
        SELECT to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS ends_on
        FROM seller_plan_grants
        WHERE host = ${host} AND period_end > now()
      `),
    )[0];
    return row?.ends_on ?? null;
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

export async function readSellerPlanHostStatus(
  rawHost: string,
  opts: { buyable?: boolean } = {},
): Promise<SellerPlanHostStatus | null> {
  const host = parseSellerHostParam(rawHost);
  if (!host) return null;
  let db: Exec | null = null;
  try {
    db = getDb();
  } catch (error) {
    logServerErrorSafe("seller_plan_status_db", error);
  }
  const offer = await readSellerPlanOffer(host);
  let buyable: SellerPlanBuyable | null = null;
  let activeUntil: string | null = null;
  if (db) {
    if (opts.buyable !== false) {
      try {
        buyable = await readSellerPlanBuyable(db, host);
      } catch (error) {
        logServerErrorSafe("seller_plan_status_buyable_unreadable", error);
      }
    }
    try {
      activeUntil = await readSellerPlanActiveUntil(db, host);
    } catch (error) {
      logServerErrorSafe("seller_plan_status_grant_unreadable", error);
    }
  }
  return { host, offer, buyable, activeUntil };
}
