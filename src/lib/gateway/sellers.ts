// ============================================================
// Catalog sellers a Circle Gateway balance might pay (2026-12-22, stage 1, read only).
//
// Same bar as find_x402_sellers: active listing, at least one paid attempt by vet402 in the
// last 30 days, and a delivered rate of at least 80% of judged attempts (FIND_MIN_DELIVERED_RATE).
// Then at least one accept in raw_accepts is exact on a Gateway chain with that chain's USDC.
// plan.ts re-checks each accept against the fixed table. Accepts are the catalog copy, not a live 402.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { GATEWAY_CHAINS } from "./chains";
import type { GatewaySellerRow } from "./plan";

type Db = NonNullable<ReturnType<typeof getDb>>;

/** Rows read at most. plan.ts returns GATEWAY_PLAN_MAX_SELLERS of them. */
export const GATEWAY_SELLER_POOL = 200;

const DELIVERED = sql.raw(deliveredPredicate("pu"));
const RESULT_UNSEEN = sql.raw(settledResultUnseenPredicate("pu"));
const MIN_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

export function gatewaySellersSql(limit = GATEWAY_SELLER_POOL) {
  const paid = sql.join(
    PAID_ATTEMPT_STATUSES.map((s) => sql`${s}::text`),
    sql`, `,
  );
  const pairs = sql.join(
    GATEWAY_CHAINS.map((c) => sql`(${c.caip2}::text, ${c.usdc}::text)`),
    sql`, `,
  );
  return sql`
    WITH l1 AS (
      SELECT pu.endpoint_id,
             count(*)::int AS paid_attempts_30d,
             count(*) FILTER (WHERE ${DELIVERED})::int AS delivered_30d
      FROM x402_l1_purchases pu
      WHERE pu.attempted_at > now() - (${FIND_WINDOW_DAYS}::int * interval '1 day')
        AND pu.status IN (${paid})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      GROUP BY pu.endpoint_id
      HAVING count(*) FILTER (WHERE ${DELIVERED}) >= 1
        AND count(*) FILTER (WHERE ${DELIVERED}) * 100 >= ${MIN_PCT}::int * count(*) FILTER (WHERE NOT ${RESULT_UNSEEN})
    )
    SELECT e.id::text AS id,
           e.resource_url,
           e.method,
           e.raw_accepts,
           l1.delivered_30d,
           l1.paid_attempts_30d
    FROM l1
    JOIN x402_endpoints e ON e.id = l1.endpoint_id
    WHERE e.status = 'active'::text
      AND jsonb_typeof(e.raw_accepts) = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(e.raw_accepts) o
        JOIN (VALUES ${pairs}) AS g(network, usdc)
          ON o->>'network' = g.network AND lower(o->>'asset') = g.usdc
        WHERE o->>'scheme' = 'exact'
      )
    ORDER BY l1.delivered_30d DESC, e.resource_url ASC, e.id ASC
    LIMIT ${limit}::int`;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export async function readGatewaySellers(db: Db, limit = GATEWAY_SELLER_POOL): Promise<GatewaySellerRow[]> {
  const raw = await db.execute(gatewaySellersSql(limit));
  return rowsOf(raw).map((r) => ({
    observatoryId: String(r.id),
    url: String(r.resource_url),
    method: typeof r.method === "string" && r.method !== "" ? r.method : null,
    rawAccepts: r.raw_accepts,
    delivered30d: Number(r.delivered_30d ?? 0),
    paidAttempts30d: Number(r.paid_attempts_30d ?? 0),
  }));
}
