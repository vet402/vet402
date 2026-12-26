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
/** Whole micro-dollars for a finite USD amount, or null when conversion is unsafe. */
export declare function usdToMicrosFloor(usd: number): bigint | null;
/** Micros implied by SDK `amountUsd` (micros / 1e6). Inverse of display rounding. */
export declare function amountUsdToMicrosExact(amountUsd: number): bigint | null;
