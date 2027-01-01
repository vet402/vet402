export const PROTECT_ORDERS_SECTION_TITLE = "Orders paid with vet402 Protect";

export const PROTECT_ORDERS_ABOUT_LINE =
  "vet402 has not checked who the payers are. These orders are separate from vet402's own paid tests and change no verdict.";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function protectOrdersSummaryLine(released: number, returned: number, payers: number | null): string {
  const from = payers === null ? "" : ` They came from ${count(payers, "payer")}.`;
  return `In the last 30 days, the Protect judge released ${count(released, "order")} to this seller and returned ${count(returned, "order")} to the payer.${from}`;
}
