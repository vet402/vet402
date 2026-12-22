// ============================================================
// ホストの直近30日の Base USDC 受取。402 と /sellers/<host> が同じ式を使う。
// 入口: readHostReceipt / readSellerPlanOffer。呼び手: seller-plan-pg と売り手頁。
// 注意: 数えられないときは安い段を作らない。頁は額を出さず、支払いは呼び手が止める。
// 支払いの署名モジュールは読まない（/sellers の頁から辿れるため）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  SELLER_PLAN_RECEIPT_ASSET,
  SELLER_PLAN_RECEIPT_CHAIN,
  SELLER_PLAN_ZERO_PAYEE,
  sellerPlanTierForReceipt,
  type SellerPlanTierName,
} from "@/lib/billing/seller-plan-tiers";
import { parseSellerHostParam, sellerHostResourceKeyWhere } from "@/lib/sellers/host";

type Exec = { execute(q: SQL): Promise<unknown> };

export type HostReceipt = { receivedAtomic: string; windowEnd: string };

export type SellerPlanOffer = { tier: SellerPlanTierName; usd: string; amountAtomic: string };

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

/**
 * 正典（r2.sql の usd_ok）と同じ意味の合計。
 * chain・asset・wash_flag・30日は行の条件。confirmed かつ payee が 0x0 でない額だけを足す。
 * 窓の終わりは、その比較に使った now()。
 *
 * 2026-12-22 費用: 前は settlements を先に全部読んでから host で絞っていた（9.5 GB の表の全読み）。
 * host の出品を先に索引で引き（MATERIALIZED）、出品ごとに settlements_endpoint_idx で読む（LATERAL）。答えは同じ。
 */
export async function readHostReceipt(db: Exec, host: string): Promise<HostReceipt> {
  const rows = rowsOf<{ received_atomic: string; window_end: string }>(
    await db.execute(sql`
      WITH host_endpoints AS MATERIALIZED (
        SELECT e.id FROM x402_endpoints e
        WHERE ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
      )
      SELECT COALESCE((
        SELECT SUM(paid.received)
        FROM host_endpoints h
        CROSS JOIN LATERAL (
          SELECT SUM(s.amount::numeric) FILTER (
            WHERE s.attribution = 'confirmed'
              AND lower(s.payee) <> ${SELLER_PLAN_ZERO_PAYEE}
          ) AS received
          FROM settlements s
          WHERE s.endpoint_id = h.id
            AND s.chain = ${SELLER_PLAN_RECEIPT_CHAIN}
            AND s.asset = ${SELLER_PLAN_RECEIPT_ASSET}
            AND s.wash_flag = 'none'
            AND s.block_time >= bounds.window_end - interval '30 days'
        ) paid
      ), 0)::text AS received_atomic,
      to_char(bounds.window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS window_end
      FROM (SELECT now() AS window_end) bounds
    `),
  );
  const row = rows[0];
  if (!row?.window_end) throw new Error("seller_plan_receipt_unreadable");
  return { receivedAtomic: String(row.received_atomic), windowEnd: String(row.window_end) };
}

/** 頁の一行。DB が無い、表が無い、受取が読めないときは null（額を出さない）。 */
export async function readSellerPlanOffer(host: string): Promise<SellerPlanOffer | null> {
  const parsed = parseSellerHostParam(host);
  if (!parsed) return null;
  try {
    const db = getDb();
    if (!db) return null;
    const receipt = await readHostReceipt(db, parsed);
    const tier = sellerPlanTierForReceipt(receipt.receivedAtomic);
    return { tier: tier.tier, usd: tier.usd, amountAtomic: tier.amountAtomic };
  } catch (error) {
    logServerErrorSafe("seller_plan_offer_unreadable", error);
    return null;
  }
}
