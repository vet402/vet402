// ============================================================
// KEYLESS_DAILY_FREE_LIMIT、OVERAGE_DEFAULT_PRICE_ATOMIC、OVERAGE_ROUTE_DECISION、OVERAGE_ROUTE_RESOURCE_DECISION、keylessDailyEnabled、overagePriceAtomic を export する。
// 入口: KEYLESS_DAILY_FREE_LIMIT、OVERAGE_DEFAULT_PRICE_ATOMIC、OVERAGE_ROUTE_DECISION、OVERAGE_ROUTE_RESOURCE_DECISION、keylessDailyEnabled、overagePriceAtomic。
// ============================================================
export const KEYLESS_DAILY_FREE_LIMIT = 100;

export const OVERAGE_DEFAULT_PRICE_ATOMIC = "2000";

export const OVERAGE_ROUTE_DECISION = "overage:decision";
export const OVERAGE_ROUTE_RESOURCE_DECISION = "overage:resource-decision";

export function keylessDailyEnabled(): boolean {
  const v = process.env.KEYLESS_DAILY_X402?.trim();
  if (!v) return false;
  return v === "1" || v.toLowerCase() === "true";
}

export function overagePriceAtomic(): string {
  const raw = process.env.X402_OVERAGE_PRICE_ATOMIC?.trim();
  if (!raw) return OVERAGE_DEFAULT_PRICE_ATOMIC;
  if (!/^[1-9]\d*$/.test(raw)) return OVERAGE_DEFAULT_PRICE_ATOMIC;
  return raw;
}