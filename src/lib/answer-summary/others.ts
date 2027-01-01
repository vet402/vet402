// ============================================================
// その掲載へ、ほかの誰が払っているか（30 日の決済の数と、財布の数）。判定の facts にすでにある値だけを使い、読みを足さない。
// 数は wash_flag none の決済: vet402 の財布・他社の測定の財布・売り手とつながる財布は入らない。
// 入口: othersOf（facts から）、othersText（check の summary.record）、OTHERS_NOTE（find の how_to_use）。
// ============================================================
export type Others30d = { payments: number; wallets: number };

export function othersOf(facts: unknown): Others30d | null {
  const f = facts as { settlement_30d_real?: unknown; unique_payers_30d_real?: unknown } | null | undefined;
  const [payments, wallets] = [f?.settlement_30d_real, f?.unique_payers_30d_real];
  return Number.isInteger(payments) && Number.isInteger(wallets) ? { payments: payments as number, wallets: wallets as number } : null;
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

export function othersText(o: Others30d): string {
  return o.payments === 0
    ? "No payment from others seen in 30 days on indexed chains. That is no proof of no buyers."
    : `${count(o.payments, "payment")} to this listing from ${count(o.wallets, "wallet")} in 30 days, without vet402, measuring services and wallets tied to the seller.`;
}

export const OTHERS_NOTE =
  "others_30d is what other wallets paid this one listing (one URL and method), without vet402, measuring services and wallets tied to the seller. Some chains are not indexed, so 0 is no proof of no buyers. " +
  "It is left out when the seller lists more than one URL with the same payTo and price, because a transfer does not name the URL.";
