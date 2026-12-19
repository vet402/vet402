/** Protect lite session-batch fee (frozen types.ts / BP:1063). Integer 6-decimal base units only. */

export function batchFeeFor(amountBase: bigint): bigint {
  const pct = (amountBase * 100n) / 10_000n;
  const cap = (amountBase * 1000n) / 10_000n;
  const floorMin = 10_000n;
  const want = pct > floorMin ? pct : floorMin;
  return want < cap ? want : cap;
}

export function amountBaseFromUsd(amountUsd: number): bigint {
  return BigInt(Math.round(amountUsd * 1_000_000));
}

/** Six-decimal USD string from 6-digit integer base units. */
export function formatFeeEstimateUsd(feeBaseUnits: bigint): string {
  const whole = feeBaseUnits / 1_000_000n;
  const frac = feeBaseUnits % 1_000_000n;
  return `${whole}.${frac.toString().padStart(6, "0")}`;
}