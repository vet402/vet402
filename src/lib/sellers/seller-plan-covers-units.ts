/** 頁と売り手頁の先頭で同じ上限表記を使う（billing は触らない）。 */
export function usdOfUnits(units: bigint): string {
  const cents = units / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}
