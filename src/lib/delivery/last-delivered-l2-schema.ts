// L2 label on the purchase vet402 counts as last delivered (discovery extensions).
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { isDeliveredPurchaseRow } from "@/lib/delivery/pay-policy-hints";
import { toIsoUtc } from "@/lib/util/iso-utc";

export type LastDeliveredL2Schema = "match" | "mismatch" | "no_declaration" | "not_checked";

const L2_VALUES = new Set<string>(["match", "mismatch", "no_declaration", "not_checked"]);

function parseL2(v: unknown): LastDeliveredL2Schema | null {
  const s = String(v ?? "");
  return L2_VALUES.has(s) ? (s as LastDeliveredL2Schema) : null;
}

/** Feed window rows: last delivered purchase at `lastDeliveredAt`, same rule as lastDeliveredPurchaseOf. */
export function lastDeliveredL2SchemaOf(
  pRows: readonly Record<string, unknown>[],
  lastDeliveredAt: string | null,
): LastDeliveredL2Schema | null {
  if (lastDeliveredAt === null) return null;
  const at = Date.parse(lastDeliveredAt);
  for (const r of pRows) {
    if (!isDeliveredPurchaseRow(r)) continue;
    const iso = toIsoUtc(r.attempted_at as string | Date | null | undefined);
    if (iso === null || Date.parse(iso) !== at) continue;
    return parseL2(r.l2_schema);
  }
  return null;
}

type Db = NonNullable<ReturnType<typeof getDb>>;

/** Latest delivered purchase per endpoint in the find/delivery 30-day window. */
export async function readLastDeliveredL2SchemaForEndpoints(db: Db, endpointIds: readonly string[]): Promise<Map<string, LastDeliveredL2Schema>> {
  const out = new Map<string, LastDeliveredL2Schema>();
  if (endpointIds.length === 0) return out;
  const dp = deliveredPredicate("pu");
  const raw = await db.execute(sql`
    SELECT DISTINCT ON (pu.endpoint_id) pu.endpoint_id::text AS endpoint_id, pu.l2_schema
    FROM x402_l1_purchases AS pu
    WHERE pu.endpoint_id IN (${sql.join(
      endpointIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
        AND pu.attempted_at > now() - (${FIND_WINDOW_DAYS} * interval '1 day')
      AND ${sql.raw(dp)}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
  for (const r of rows) {
    const l2 = parseL2(r.l2_schema);
    if (l2) out.set(String(r.endpoint_id), l2);
  }
  return out;
}