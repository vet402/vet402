/** 公開面: 202 で追いかけて final failed と確かめた行の数え方（delivery.ts・fix-modes.ts と同じ）。 */
export const ASYNC_202_FINAL_FAILED_COUNTING_NOTE =
  "A 202 whose result URL vet402 fetched and found finally failed stays in this count. It counts against the seller once vet402 has seen seller-side failures on two different UTC days (since rules 2026-12-09.1)." as const;