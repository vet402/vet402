import { DEFAULT_MAX_PER_TX_USD } from "./pay-or-refuse.js";

export type MaxPerTxUsdResolution = {
  effective: number;
  ceiling: number;
  requested?: number;
  clamped: boolean;
  /** Caller passed a finite number that is zero, negative, or not usable as a cap. */
  refusedInput?: boolean;
};

/** Same rules as MCP ceiling.ts. `ceilingUsd` replaces env for SDK callers. */
export function resolveMaxPerTxUsd(
  requested: number | undefined,
  ceilingUsd: number | undefined,
): MaxPerTxUsdResolution {
  const parsed = typeof ceilingUsd === "number" && Number.isFinite(ceilingUsd) && ceilingUsd > 0 ? ceilingUsd : Number.NaN;
  const ceiling = Number.isFinite(parsed) ? parsed : DEFAULT_MAX_PER_TX_USD;
  if (typeof requested === "number" && Number.isFinite(requested)) {
    if (requested <= 0) {
      return { effective: ceiling, ceiling, requested, clamped: false, refusedInput: true as const };
    }
    return {
      effective: Math.min(requested, ceiling),
      ceiling,
      requested,
      clamped: requested > ceiling,
    };
  }
  if (typeof requested === "number") {
    return { effective: ceiling, ceiling, clamped: false, refusedInput: true };
  }
  return {
    effective: ceiling,
    ceiling,
    clamped: false,
  };
}

/** USD passed to safePay so the internal micro cap never exceeds `maxMicros`. */
export function maxUsdForMicrosCap(maxMicros: bigint): number {
  const usd = Number(maxMicros) / 1_000_000;
  const back = usdToMicrosFloor(usd);
  if (back === maxMicros) return usd;
  if (maxMicros <= 0n) return 0;
  return Number(maxMicros - 1n) / 1_000_000;
}

const USDC_MICRO = 1_000_000;

/**
 * The largest whole number of micro-USD that still fits under `usd` (same rule as safePay / findAndPay).
 * Returns null when the amount is not usable as a cap (non-finite, non-positive, or unsafe to convert).
 */
export function usdToMicrosFloor(usd: number): bigint | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  let m = Math.floor(usd * USDC_MICRO);
  if (!Number.isFinite(m) || !Number.isSafeInteger(m)) return null;
  while ((m + 1) / USDC_MICRO <= usd) m += 1;
  while (m > 0 && m / USDC_MICRO > usd) m -= 1;
  if (m < 1 || !Number.isSafeInteger(m)) return null;
  return BigInt(m);
}

/** Micros implied by SDK `amountUsd` (micros / 1e6). Inverse of display rounding. */
export function amountUsdToMicrosExact(amountUsd: number): bigint | null {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;
  const micros = Math.round(amountUsd * 1_000_000);
  if (!Number.isFinite(micros) || micros < 1 || micros > Number.MAX_SAFE_INTEGER) return null;
  return BigInt(micros);
}