// ============================================================
// 週次の固定窓 [直近月曜−30日, 直近月曜)（UTC）。2026-12-31 /delivery/results。
// ============================================================

import { toIsoUtc } from "@/lib/util/iso-utc";

export const DELIVERY_RESULTS_WINDOW_DAYS = 30;

/** その時刻を含む週の月曜 00:00 UTC（月曜当日なら当日 00:00）。 */
export function utcMondayStart(d: Date): Date {
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = day.getUTCDay();
  const sinceMonday = (dow + 6) % 7;
  day.setUTCDate(day.getUTCDate() - sinceMonday);
  return day;
}

export type DeliveryResultsPeriod = {
  periodStart: string;
  periodEnd: string;
  periodStartDate: Date;
  periodEndDate: Date;
};

export function deliveryResultsPeriod(now: Date = new Date()): DeliveryResultsPeriod {
  const periodEndDate = utcMondayStart(now);
  const periodStartDate = new Date(periodEndDate);
  periodStartDate.setUTCDate(periodStartDate.getUTCDate() - DELIVERY_RESULTS_WINDOW_DAYS);
  const periodStart = toIsoUtc(periodStartDate);
  const periodEnd = toIsoUtc(periodEndDate);
  if (periodStart === null || periodEnd === null) throw new Error("delivery-results: invalid period");
  return { periodStart, periodEnd, periodStartDate, periodEndDate };
}