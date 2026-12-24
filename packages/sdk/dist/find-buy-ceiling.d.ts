export type MaxPerTxUsdResolution = {
    effective: number;
    ceiling: number;
    requested?: number;
    clamped: boolean;
};
/** Same rules as MCP ceiling.ts. `ceilingUsd` replaces env for SDK callers. */
export declare function resolveMaxPerTxUsd(requested: number | undefined, ceilingUsd: number | undefined): MaxPerTxUsdResolution;
/** Whole micro-dollars for a finite USD amount, or null when conversion is unsafe. */
export declare function usdToMicrosFloor(usd: number): bigint | null;
