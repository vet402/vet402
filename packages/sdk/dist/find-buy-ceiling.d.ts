export type MaxPerTxUsdResolution = {
    effective: number;
    ceiling: number;
    requested?: number;
    clamped: boolean;
    /** Caller passed a finite number that is zero, negative, or not usable as a cap. */
    refusedInput?: boolean;
};
/** Same rules as MCP ceiling.ts. `ceilingUsd` replaces env for SDK callers. */
export declare function resolveMaxPerTxUsd(requested: number | undefined, ceilingUsd: number | undefined): MaxPerTxUsdResolution;
/** USD passed to safePay so the internal micro cap never exceeds `maxMicros`. */
export declare function maxUsdForMicrosCap(maxMicros: bigint): number;
/**
 * The largest whole number of micro-USD that still fits under `usd` (same rule as safePay / findAndPay).
 * Returns null when the amount is not usable as a cap (non-finite, non-positive, or unsafe to convert).
 */
export declare function usdToMicrosFloor(usd: number): bigint | null;
/** Micros implied by SDK `amountUsd` (micros / 1e6). Inverse of display rounding. */
export declare function amountUsdToMicrosExact(amountUsd: number): bigint | null;
