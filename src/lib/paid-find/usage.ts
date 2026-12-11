import { recordClientUsage } from "@/lib/api/client-usage";

/** 200 だけを client_usage_daily の paid:find に足す。402 は数えない。 */
export function notePaidFindUsage(headers: Headers, status: number): void {
  if (status !== 200) return;
  recordClientUsage(headers, "paid:find");
}
