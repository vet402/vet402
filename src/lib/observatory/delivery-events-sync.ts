// A-L10: L1 の売り手側失敗の確定と返金の確認から x402_delisting_events へ書く（公開 changes と Webhook と同じ行）。
import { sql } from "drizzle-orm";
import {
  recordDeliveryFailedEvent,
  recordDeliveryRefundedEvent,
  type EndpointEventsDb,
} from "@/lib/observatory/endpoint-events";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { classifySellerRow, SIGNED_ROW_STATUSES } from "@/lib/sellers/fix-modes";
import { readSellerFailureDays, sellerRowColumnsSql, toRowFacts } from "@/lib/sellers/reader";
import { logServerErrorSafe } from "@/lib/util/log-safe";

type Db = EndpointEventsDb;

const rowsOf = <T>(raw: unknown) =>
  (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];

const SIGNED_LIST = [...SIGNED_ROW_STATUSES];

/** 出品の公開購入行を読み、confirmedSeller になった行ごとに delivery_failed を1回だけ書く。 */
export async function syncDeliveryFailedEventsForEndpoint(db: Db, endpointId: string): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  try {
    const raw = await db.execute(sql`
      SELECT pu.id::text AS id,
             pu.endpoint_id::text AS endpoint_id,
             pu.status,
               ${sellerRowColumnsSql}
      FROM x402_l1_purchases pu
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.endpoint_id = ${endpointId}::uuid
        AND pu.status IN (${sql.join(SIGNED_LIST.map((st) => sql`${st}`), sql`, `)})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    `);
    const failureDays = await readSellerFailureDays(db, [endpointId]);
    const days = failureDays.get(endpointId);
    for (const row of rowsOf<Record<string, unknown>>(raw)) {
      const facts = toRowFacts(row);
      const purchaseId = String(row.id);
      const c = classifySellerRow(facts, { sellerFailureDays: days });
      if (!c.confirmedSeller) continue;
      await recordDeliveryFailedEvent(db, endpointId, purchaseId, facts.attemptedAt);
    }
  } catch (error) {
    logServerErrorSafe("l1.delivery_failed_events", error);
  }
}

/** 索引に載った返金 1 件について、公開の購入が結びつく endpoint に delivery_refunded を書く。 */
export async function syncDeliveryRefundedForTransfer(
  db: Db,
  transfer: { fromAddress: string; txHash: string; logIndex: number; amount: string; blockTime: Date },
): Promise<void> {
  if (!paidChangeNotifyEnabled()) return;
  try {
    const payTo = transfer.fromAddress.toLowerCase();
    const pick = rowsOf<{ endpoint_id: string }>(
      await db.execute(sql`
        SELECT pu.endpoint_id::text AS endpoint_id
        FROM x402_l1_purchases pu
        WHERE lower(pu.pay_to) = ${payTo}
          AND pu.status = 'settled'
          AND ${sql.raw(publicPurchaseVisible("pu"))}
        ORDER BY pu.attempted_at DESC
        LIMIT 1
      `),
    );
    const endpointId = pick[0]?.endpoint_id;
    if (!endpointId) return;
    const blockTime =
      transfer.blockTime instanceof Date ? transfer.blockTime.toISOString() : new Date(transfer.blockTime).toISOString();
    await recordDeliveryRefundedEvent(db, endpointId, {
      refundTxHash: transfer.txHash,
      logIndex: transfer.logIndex,
      amount: transfer.amount,
      blockTime,
      payTo,
      network: "eip155:8453",
    });
  } catch (error) {
    logServerErrorSafe("l1.delivery_refunded_events", error);
  }
}