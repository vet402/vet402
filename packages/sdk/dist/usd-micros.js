const USDC_MICRO = 1_000_000;
/**
 * The largest whole number of micro-USD that still fits under `usd` (same rule as safePay / findAndPay).
 * Returns null when the amount is not usable as a cap (non-finite, non-positive, or unsafe to convert).
 */
export function usdToMicrosFloor(usd) {
    if (!Number.isFinite(usd) || usd <= 0)
        return null;
    let m = Math.floor(usd * USDC_MICRO);
    if (!Number.isFinite(m) || !Number.isSafeInteger(m))
        return null;
    while ((m + 1) / USDC_MICRO <= usd)
        m += 1;
    while (m > 0 && m / USDC_MICRO > usd)
        m -= 1;
    if (m < 1 || !Number.isSafeInteger(m))
        return null;
    return BigInt(m);
}
