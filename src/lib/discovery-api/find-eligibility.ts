import { sql } from "drizzle-orm";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS, findJudgedAttempts } from "@/lib/find/rank";
import type { Db } from "./catalog-read";

const DELIVERED = sql.raw(deliveredPredicate("pu"));
const RESULT_UNSEEN = sql.raw(settledResultUnseenPredicate("pu"));
const PAID_LIST = sql.join(
  PAID_ATTEMPT_STATUSES.map((s) => sql`${s}::text`),
  sql`, `,
);

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function uuidArray(ids: readonly string[]) {
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
}

export type EndpointFindDeliveryStats = {
  paidAttempts30d: number;
  delivered30d: number;
  resultUnseen30d: number;
};

/** Same 80% gate as GET /api/v1/find (delivered / (paid − result_unseen), min one paid test). */
export function passesFindDeliveredRate(stats: EndpointFindDeliveryStats): boolean {
  if (stats.paidAttempts30d < 1) return false;
  const judged = findJudgedAttempts({
    paidAttempts30d: stats.paidAttempts30d,
    resultUnseen30d: stats.resultUnseen30d,
  });
  if (judged <= 0) return false;
  return stats.delivered30d / judged >= FIND_MIN_DELIVERED_RATE;
}

/** One grouped read for many endpoints (same window and predicates as find reads). */
export async function readEndpointFindDeliveryStats(
  db: Db,
  endpointIds: readonly string[],
): Promise<Map<string, EndpointFindDeliveryStats>> {
  const out = new Map<string, EndpointFindDeliveryStats>();
  if (endpointIds.length === 0) return out;
  const raw = await db.execute(sql`
    SELECT pu.endpoint_id::text AS id,
           count(*)::int AS paid_attempts_30d,
           count(*) FILTER (WHERE ${DELIVERED})::int AS delivered_30d,
           count(*) FILTER (WHERE ${RESULT_UNSEEN})::int AS result_unseen_30d
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id = ANY(${uuidArray(endpointIds)})
      AND pu.attempted_at > now() - (${FIND_WINDOW_DAYS}::int * interval '1 day')
      AND pu.status IN (${PAID_LIST})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    GROUP BY pu.endpoint_id`);
  for (const r of rowsOf(raw)) {
    out.set(String(r.id), {
      paidAttempts30d: Number(r.paid_attempts_30d ?? 0),
      delivered30d: Number(r.delivered_30d ?? 0),
      resultUnseen30d: Number(r.result_unseen_30d ?? 0),
    });
  }
  return out;
}