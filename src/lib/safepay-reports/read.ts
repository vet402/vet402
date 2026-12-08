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

/**
 * resultUnseen（2026-12-08.1）: delivered=false で、買い手の SDK が記録した response_status が 202 Accepted か無い報告
 * （SDK は答えが無いとき 0 を署名する・packages/sdk/src/safe-pay.ts の `pr.response?.status ?? 0`）。
 * 買い手も結果を見届けていないので notDelivered に入れない（vet402 の台帳の settledResultUnseen と同じ形）。
 * 古いキャッシュ・呼び手には無い（0 とみなす）。
 */
export type SafepayReportCounts = { delivered: number; notDelivered: number; resultUnseen?: number };

export const SAFEPAY_REPORTS_API_PATH = "/api/v1/safepay/reports";
export const SAFEPAY_DOCS_PATH = "/docs/safe-pay";

export async function safepayReportCountsForHost(db: Exec | null, host: string): Promise<SafepayReportCounts | "not_open"> {
  if (!db) return "not_open";
  try {
    const rows = rowsOf<{ delivered: unknown; not_delivered: unknown; result_unseen: unknown }>(
      await db.execute(sql`
        SELECT count(*) FILTER (WHERE delivered) AS delivered,
               count(*) FILTER (WHERE NOT delivered AND response_status IS NOT NULL AND response_status NOT IN (0, 202)) AS not_delivered,
               count(*) FILTER (WHERE NOT delivered AND (response_status IS NULL OR response_status IN (0, 202))) AS result_unseen
        FROM safepay_reports WHERE host = ${host.toLowerCase()}
      `),
    );
    const r = rows[0];
    return {
      delivered: Number(r?.delivered ?? 0),
      notDelivered: Number(r?.not_delivered ?? 0),
      resultUnseen: Number(r?.result_unseen ?? 0),
    };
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
  const unseen = counts.resultUnseen ?? 0;
  const total = counts.delivered + counts.notDelivered + unseen;
  if (total === 0) return "No buyer has reported a safePay payment to this seller yet.";
  const unseenPart =
    unseen > 0
      ? `, and ${unseen} where the seller answered 202 Accepted or gave no answer, so the buyer did not see the result (not counted as not delivered)`
      : "";
  return `Buyers who paid through safePay reported ${counts.delivered} delivered and ${counts.notDelivered} not delivered${unseenPart}. A report counts when the buyer's signed receipt checks and its transaction is on chain.`;
}
