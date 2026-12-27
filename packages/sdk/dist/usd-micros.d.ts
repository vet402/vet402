/**
 * The largest whole number of micro-USD that still fits under `usd` (same rule as safePay / findAndPay).
 * Returns null when the amount is not usable as a cap (non-finite, non-positive, or unsafe to convert).
 */
export declare function usdToMicrosFloor(usd: number): bigint | null;
