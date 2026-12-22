// ============================================================
// x402DelistingEvents を x402Endpoints と結合して読み、toPublicChange を通した配列を返す。
// 入口: listObservatoryChanges。
// ============================================================
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { x402DelistingEvents, x402Endpoints } from "@/lib/db/schema";
import { parseSellerHostParam, sellerHostEqIndexed } from "@/lib/sellers/host";
import { publicDeliveryEventVisible } from "@/lib/observatory/delivery-feed";
import { toPublicChange, type PublicChange } from "@/lib/observatory/public-change";

export async function listObservatoryChanges(params: {
  since?: string | null;
  host?: string | null;
  limit?: number;
}): Promise<PublicChange[]> {
  const db = getDb();
  if (!db) return [];
  const limit = Math.min(100, Math.max(1, params.limit ?? 50));
  const host = params.host ? parseSellerHostParam(params.host) : null;
  if (params.host && !host) return [];

  try {
    const rows = await db
      .select({
        id: x402DelistingEvents.id,
        endpointId: x402DelistingEvents.endpointId,
        eventType: x402DelistingEvents.eventType,
        detectedOn: x402DelistingEvents.detectedOn,
        prevValue: x402DelistingEvents.prevValue,
        newValue: x402DelistingEvents.newValue,
        createdAt: x402DelistingEvents.createdAt,
        resourceKey: x402Endpoints.resourceKey,
      })
      .from(x402DelistingEvents)
      .innerJoin(x402Endpoints, eq(x402DelistingEvents.endpointId, x402Endpoints.id))
      .where(
        and(
          params.since
            ? // ids are random UUIDs: page by (created_at, id), the same order the rows are read in.
              sql`(${x402DelistingEvents.createdAt}, ${x402DelistingEvents.id}) > (
                SELECT e.created_at, e.id FROM x402_delisting_events e WHERE e.id = ${params.since}::uuid
              )`
            : sql`true`,
          // pattern 索引で絞る同値の形（2026-12-22 P1・host.ts の sellerHostEqIndexed）。
          host ? sellerHostEqIndexed(sql`${x402Endpoints.resourceKey}`, host) : sql`true`,
          sql`${x402DelistingEvents.eventType} IN ('delisted','relisted','settle_drop','verdict_changed','payto_changed','endpoint_down','endpoint_recovered','price_changed','delivery_failed','delivery_refunded')`,
          sql.raw(publicDeliveryEventVisible("x402_delisting_events")),
        ),
      )
      .orderBy(x402DelistingEvents.createdAt, x402DelistingEvents.id)
      .limit(limit);

    const out: PublicChange[] = [];
    for (const row of rows) {
      const change = toPublicChange({
        id: row.id,
        endpointId: row.endpointId,
        eventType: row.eventType,
        detectedOn: row.detectedOn,
        prevValue: row.prevValue,
        newValue: row.newValue,
        createdAt: row.createdAt,
        resourceKey: row.resourceKey,
      });
      if (change) out.push(change);
    }
    return out;
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
}