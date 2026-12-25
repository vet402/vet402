// ============================================================
// 記録頁の購入行に載せる「誰から言い出したか」の印（2026-12-26 exchange-label）。
// reader.ts は sellerRequestId を公開の購入型に載せないので、ここで別読みする。
// 盲検中の行は publicPurchaseVisible で外す（印だけ先に出さない）。
// ============================================================
import { sql } from "drizzle-orm";
import { recordRowKey } from "@/lib/sellers/board";
import { publicPurchaseVisible } from "./blind";
import { PAID_ATTEMPT_STATUSES } from "./l1-public-aggregate";
import {
  SELLER_RETEST_REQUESTS,
  type SellerRetestRequest,
} from "./seller-retest-requests";
import { sellerRetestLabelForPurchaseId, type SellerRetestPurchaseLabel } from "./seller-retest-public";

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  return ((raw as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

function isoOf(v: unknown): string {
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

/** 表示している購入行（recordRowKey）ごとの印。印が無い行は入れない。 */
export async function readRecordPageRetestLabels(
  db: Exec,
  endpointId: string,
  list: readonly SellerRetestRequest[] = SELLER_RETEST_REQUESTS,
): Promise<Map<string, SellerRetestPurchaseLabel>> {
  const out = new Map<string, SellerRetestPurchaseLabel>();
  const statusList = PAID_ATTEMPT_STATUSES.map((st) => sql`${st}`);
  const raw = await db.execute(sql`
    SELECT pu.attempted_at, pu.status, pu.tx_hash,
           pu.raw_response_meta->>'sellerRequestId' AS seller_request_id
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id = ${endpointId}
      AND pu.status IN (${sql.join(statusList, sql`, `)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
  `);
  for (const r of rowsOf(raw)) {
    const label = sellerRetestLabelForPurchaseId(r.seller_request_id == null ? null : String(r.seller_request_id), list);
    if (label === null) continue;
    const key = recordRowKey(isoOf(r.attempted_at), String(r.status), r.tx_hash == null ? null : String(r.tx_hash));
    out.set(key, label);
  }
  return out;
}
