/** 公開面: 202 で追いかけて final failed と確かめた行の数え方（delivery.ts・fix-modes.ts と同じ）。 */
export const ASYNC_202_FINAL_FAILED_COUNTING_NOTE =
  "A settled 202 whose result URL vet402 fetched and found finally failed is not counted on the seller's side on the UTC day vet402 confirmed final; from a second UTC day it is l1_paid_not_delivered and counts against the seller since rules 2026-12-09.1." as const;