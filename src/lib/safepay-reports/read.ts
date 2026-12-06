// ============================================================
// 売り手頁の「買い手の報告」の数（SAFE_PAY B4・2026-12-06）。DB だけを読む。
//
// 出すのは host ごとの届いた数と届かなかった数だけ。本文・payer・tx は出さない。
// 表がまだ無い（owner の承認前）なら "not_open" を返し、売り手頁はその旨の 1 行を出す。
// このファイルは支払いのコード・viem・チェーンの読み手を import しない（/sellers の規則）。
// ============================================================
import { sql } from "drizzle-orm";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

export type SafepayReportCounts = { delivered: number; notDelivered: number };

export const SAFEPAY_REPORTS_API_PATH = "/api/v1/safepay/reports";
export const SAFEPAY_DOCS_PATH = "/docs/safe-pay";

export async function safepayReportCountsForHost(db: Exec | null, host: string): Promise<SafepayReportCounts | "not_open"> {
  if (!db) return "not_open";
  try {
    const rows = rowsOf<{ delivered: unknown; not_delivered: unknown }>(
      await db.execute(sql`
        SELECT count(*) FILTER (WHERE delivered) AS delivered, count(*) FILTER (WHERE NOT delivered) AS not_delivered
        FROM safepay_reports WHERE host = ${host.toLowerCase()}
      `),
    );
    const r = rows[0];
    return { delivered: Number(r?.delivered ?? 0), notDelivered: Number(r?.not_delivered ?? 0) };
  } catch (error) {
    if (isMissingSchemaError(error)) return "not_open";
    throw error;
  }
}

/** The sentence on the seller page's delivery proof line (C4). Counts only, no body and no buyer. */
export function deliveryProofReportsText(counts: SafepayReportCounts | "not_open" | null): string {
  if (counts === "not_open" || counts === null) {
    return "Buyer reports from safePay are not open yet.";
  }
  const total = counts.delivered + counts.notDelivered;
  if (total === 0) return "No buyer has reported a safePay payment to this seller yet.";
  return `Buyers who paid through safePay reported ${counts.delivered} delivered and ${counts.notDelivered} not delivered. A report counts when the buyer's signed receipt checks and its transaction is on chain.`;
}
