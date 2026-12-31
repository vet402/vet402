// L2 label on the purchase vet402 counts as last delivered (discovery extensions).
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { isDeliveredPurchaseRow } from "@/lib/delivery/pay-policy-hints";
import { toIsoUtc } from "@/lib/util/iso-utc";
import type { LastDeliveredL2Schema } from "@/lib/discovery-api/x402-types";

export type { LastDeliveredL2Schema };

const L2_VALUES = new Set<string>(["match", "mismatch", "no_declaration", "not_checked"]);

function parseL2(v: unknown): LastDeliveredL2Schema | null {
  const s = String(v ?? "");
  return L2_VALUES.has(s) ? (s as LastDeliveredL2Schema) : null;
}

/** Same millisecond bucket as find `listingDetailSql` last_delivered_at (to_char MS). */
const ATTEMPTED_AT_MS_ISO = `to_char(pu.attempted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Feed window rows: last delivered purchase at `lastDeliveredAt`, same rule as lastDeliveredPurchaseOf. */
export function lastDeliveredL2SchemaOf(
  pRows: readonly Record<string, unknown>[],
  lastDeliveredAt: string | null,
): LastDeliveredL2Schema | null {
  if (lastDeliveredAt === null) return null;
  const at = Date.parse(lastDeliveredAt);
  let best: Record<string, unknown> | null = null;
  let bestKey = "";
  for (const r of pRows) {
    if (!isDeliveredPurchaseRow(r)) continue;
    const iso = toIsoUtc(r.attempted_at as string | Date | null | undefined);
    if (iso === null || Date.parse(iso) !== at) continue;
    const key = r.attempted_at instanceof Date ? r.attempted_at.toISOString() : String(r.attempted_at ?? "");
    if (best === null || key > bestKey) {
      best = r;
      bestKey = key;
    }
  }
  return best ? parseL2(best.l2_schema) : null;
}

type Db = NonNullable<ReturnType<typeof getDb>>;

export type LastDeliveredL2Wanted = { endpointId: string; lastDeliveredAt: string };

/** l2_schema on the purchase row that matches each endpoint's last_delivered_at (same instant as find MS ISO). */
export async function readLastDeliveredL2SchemaForEndpoints(
  db: Db,
  wanted: readonly LastDeliveredL2Wanted[],
): Promise<Map<string, LastDeliveredL2Schema>> {
  const out = new Map<string, LastDeliveredL2Schema>();
  if (wanted.length === 0) return out;
  const dp = deliveredPredicate("pu");
  const raw = await db.execute(sql`
    SELECT pu.endpoint_id::text AS endpoint_id, pu.l2_schema
    FROM x402_l1_purchases AS pu
    INNER JOIN (VALUES ${sql.join(
      wanted.map((w) => sql`(${w.endpointId}::uuid, ${w.lastDeliveredAt}::text)`),
      sql`, `,
    )}) AS want(endpoint_id, last_delivered_at)
      ON pu.endpoint_id = want.endpoint_id
     AND ${sql.raw(ATTEMPTED_AT_MS_ISO)} = want.last_delivered_at
    WHERE ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
      AND ${sql.raw(dp)}
    ORDER BY pu.endpoint_id, pu.attempted_at DESC
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
  const seen = new Set<string>();
  for (const r of rows) {
    const id = String(r.endpoint_id);
    if (seen.has(id)) continue;
    seen.add(id);
    const l2 = parseL2(r.l2_schema);
    if (l2) out.set(id, l2);
  }
  return out;
}