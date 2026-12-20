import { microToUsd6 } from "@/lib/price-reference/ledger-usd";

function sortMicros(values: readonly bigint[]): bigint[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function lerp(a: bigint, b: bigint, num: bigint, den: bigint): bigint {
  const prod = (b - a) * num;
  const half = den / 2n;
  if (prod >= 0n) return a + (prod + half) / den;
  return a - ((-prod + half) / den);
}

function pick(sorted: readonly bigint[], numer: bigint, denom: bigint): bigint {
  if (sorted.length === 0) return 0n;
  if (sorted.length === 1) return sorted[0]!;
  const idxNum = numer * BigInt(sorted.length - 1);
  const lo = Number(idxNum / denom);
  if (idxNum % denom === 0n) return sorted[lo]!;
  const hi = lo + 1;
  return lerp(sorted[lo]!, sorted[hi]!, idxNum % denom, denom);
}

export function medianMicro(microValues: readonly bigint[]): bigint | null {
  if (microValues.length === 0) return null;
  return pick(sortMicros(microValues), 1n, 2n);
}

export function usdPercentiles(microValues: readonly bigint[]): {
  p25: string;
  median: string;
  p75: string;
} | null {
  if (microValues.length === 0) return null;
  const sorted = sortMicros(microValues);
  return {
    p25: microToUsd6(pick(sorted, 1n, 4n)),
    median: microToUsd6(pick(sorted, 1n, 2n)),
    p75: microToUsd6(pick(sorted, 3n, 4n)),
  };
}
