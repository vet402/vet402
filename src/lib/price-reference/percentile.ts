import { microToUsd6 } from "@/lib/price-reference/ledger-usd";

function pick(sorted: readonly bigint[], q: number): bigint {
  if (sorted.length === 0) return 0n;
  if (sorted.length === 1) return sorted[0]!;
  const idx = q * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  const w = idx - lo;
  const a = Number(sorted[lo]!);
  const b = Number(sorted[hi]!);
  return BigInt(Math.round(a + w * (b - a)));
}

export function usdPercentiles(microValues: readonly bigint[]): {
  p25: string;
  median: string;
  p75: string;
} | null {
  if (microValues.length === 0) return null;
  const sorted = [...microValues].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    p25: microToUsd6(pick(sorted, 0.25)),
    median: microToUsd6(pick(sorted, 0.5)),
    p75: microToUsd6(pick(sorted, 0.75)),
  };
}