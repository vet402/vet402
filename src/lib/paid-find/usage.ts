// ============================================================
// 初めての 200 だけを client_usage_daily の paid:find に足す。
// 入口: notePaidFindUsage。
// ============================================================
import { recordClientUsage } from "@/lib/api/client-usage";

/** 初めての 200 だけを client_usage_daily の paid:find に足す。402 と already_settled の再送は数えない。 */
export function notePaidFindUsage(headers: Headers, status: number, paymentStatus?: string | null): void {
  if (status !== 200 || paymentStatus === "already_settled") return;
  recordClientUsage(headers, "paid:find");
}
