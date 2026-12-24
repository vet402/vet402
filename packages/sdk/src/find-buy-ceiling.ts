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

export function usdToMicrosFloor(usd: number): bigint {
  const units = 1_000_000;
  let m = Math.floor(usd * units);
  while (m > 0 && (m + 1) / units <= usd) m += 1;
  while (m > 0 && m / units > usd) m -= 1;
  return BigInt(m);
}