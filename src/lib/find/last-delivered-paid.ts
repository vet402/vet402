// 無料 find: 最後に届いた購入で vet402 が払った額（掲載の price_usd とは別）。
import type { ListingDetail } from "@/lib/find/declared-schema-read";

export const LAST_DELIVERED_PAID_NOTE =
  "price_usd is the seller's listed price. last_delivered_paid_usd is what vet402 paid for the last delivered answer. The price can depend on the request.";

export function lastDeliveredPaidFields(detail: ListingDetail | undefined): { last_delivered_paid_usd?: number } {
  const v = detail?.lastDeliveredPaidUsd;
  return typeof v === "number" ? { last_delivered_paid_usd: v } : {};
}

type PriceRow = { price_usd?: number | null; last_delivered_paid_usd?: number; price_note?: string };

/** 答えの先頭に一度だけ。掲載額と最後の届いた払いが違う行が一つでもあるとき。 */
export function findPriceUsdNote(rows: readonly PriceRow[], payWithNote: string | undefined): { price_usd_note?: string } {
  if (!rows.some((r) => typeof r.last_delivered_paid_usd === "number" && typeof r.price_usd === "number" && r.price_usd !== r.last_delivered_paid_usd)) {
    return {};
  }
  // 払う網を名指した答えの注記は「price_usd はその網の額」と言う。掲載の額と言うこの注記とは両立しない。
  if (payWithNote) return {};
  return { price_usd_note: LAST_DELIVERED_PAID_NOTE };
}
