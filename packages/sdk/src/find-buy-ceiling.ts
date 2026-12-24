import { DEFAULT_MAX_PER_TX_USD } from "./pay-or-refuse.js";

export type MaxPerTxUsdResolution = {
  effective: number;
  ceiling: number;
  requested?: number;
  clamped: boolean;
};

/** Same rules as MCP ceiling.ts. `ceilingUsd` replaces env for SDK callers. */
export function resolveMaxPerTxUsd(
  requested: number | undefined,
  ceilingUsd: number | undefined,
): MaxPerTxUsdResolution {
  const parsed = typeof ceilingUsd === "number" && Number.isFinite(ceilingUsd) && ceilingUsd > 0 ? ceilingUsd : Number.NaN;
  const ceiling = Number.isFinite(parsed) ? parsed : DEFAULT_MAX_PER_TX_USD;
  const wanted =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0 ? requested : undefined;
  return {
    effective: wanted === undefined ? ceiling : Math.min(wanted, ceiling),
    ceiling,
    ...(wanted === undefined ? {} : { requested: wanted }),
    clamped: wanted !== undefined && wanted > ceiling,
  };
}

/** Whole micro-dollars for a finite USD amount, or null when conversion is unsafe. */
export function usdToMicrosFloor(usd: number): bigint | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  const micros = usd * 1_000_000;
  if (!Number.isFinite(micros) || micros > Number.MAX_SAFE_INTEGER) return null;
  const m = Math.floor(micros);
  if (m < 1) return null;
  return BigInt(m);
}