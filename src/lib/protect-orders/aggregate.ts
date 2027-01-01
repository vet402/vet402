import { isAffiliatedForProtect, type AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { ProtectOutcomeRow, PayerResolution } from "@/lib/protect/evidence";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { PROTECT_ORDERS_ABOUT_LINE } from "./copy";
import { outcomeOriginMatchesSellerHost } from "./origin";
import { bucketReturnedReasonCode } from "./reason-codes";
import type { ProtectOrdersPublic } from "./types";

/** The public window. The loader picks orders with the same length. */
export const PROTECT_ORDERS_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export type ProtectOrdersAggregateInput = {
  host: string;
  rows: readonly ProtectOutcomeRow[];
  payerByUnitKey: ReadonlyMap<string, PayerResolution>;
  affiliatedLists: AffiliatedListsState;
  observedAt: Date;
};

const decidedMs = (r: ProtectOutcomeRow) => Date.parse(r.decidedAt);

/** The newest row by decision time. Rows with an unreadable time are left out. */
function newest(rows: readonly ProtectOutcomeRow[]): ProtectOutcomeRow | null {
  return rows.filter((r) => Number.isFinite(decidedMs(r))).reduce<ProtectOutcomeRow | null>((best, r) => (best && decidedMs(best) >= decidedMs(r) ? best : r), null);
}

/**
 * Totals for one seller host, or null when nothing should be shown.
 *
 * One order arrives as several rows under one payment_info_hash: the judge's row per item (reasons, no transaction) and a
 * row for the settlement (transaction, no reasons). An own mark on any row of the group, a test row included, takes the
 * order out. The transaction says where the money went and when. The judge's verdict only splits a deposit whose items
 * went both ways, and gives the reasons. Rows dated after observedAt say nothing yet.
 */
export function aggregateProtectOrdersPublic(input: ProtectOrdersAggregateInput): ProtectOrdersPublic | null {
  const lists = input.affiliatedLists;
  // Without the list of vet402's own addresses, an own order could be shown as someone else's.
  if (!lists.ok) return null;

  const groups = new Map<string, ProtectOutcomeRow[]>();
  for (const r of input.rows) {
    const hash = r.paymentInfoHash.toLowerCase();
    groups.set(hash, [...(groups.get(hash) ?? []), r]);
  }
  const observedMs = input.observedAt.getTime();
  const live = (r: ProtectOutcomeRow) => decidedMs(r) <= observedMs && r.lane !== "anvil" && isProtectAggregateChain(r.chain) && outcomeOriginMatchesSellerHost(r.origin, input.host);

  const payerOf = (r: ProtectOutcomeRow) => input.payerByUnitKey.get(normalizedUnitKey(r.paymentInfoHash, r.itemIndex))?.payerKey ?? null;
  let released = 0;
  let returned = 0;
  let lastMs = 0;
  let payerUnknown = false;
  const payers = new Set<string>();
  const reasons: Record<string, number> = {};

  for (const rows of groups.values()) {
    if (rows.some((r) => r.affiliated || isAffiliatedForProtect(r.receiver, payerOf(r), r.paymentInfoHash, lists))) continue;
    const settlements = rows.filter((r) => live(r) && (r.captureTxHash || r.voidTxHash));
    const settlement = newest(settlements);
    if (!settlement) continue;
    const settledMs = decidedMs(settlement);
    if (observedMs - settledMs > PROTECT_ORDERS_WINDOW_MS) continue;

    const captured = settlements.some((r) => r.captureTxHash);
    const voided = settlements.some((r) => r.voidTxHash);
    const items = rows.filter((r) => live(r) && r.itemIndex !== null);
    const units = [...new Set(items.map((r) => r.itemIndex))].flatMap((i) => newest(items.filter((r) => r.itemIndex === i)) ?? []);
    // No judge row to split a deposit that went both ways: one part was released and one was returned.
    const parts = units.length > 0 ? units : captured && voided ? [{ ...settlement, verdict: "pass" as const }, { ...settlement, verdict: "fail" as const, reasonCodes: newest(settlements.filter((r) => r.voidTxHash))?.reasonCodes ?? [] }] : [settlement];
    for (const unit of parts) {
      // Both transactions on one deposit: the passed items went to the seller and the rest went back.
      if (captured && (!voided || unit.verdict === "pass")) {
        released += 1;
        continue;
      }
      returned += 1;
      if (unit.verdict === "pass") continue;
      for (const key of new Set(unit.reasonCodes.map(bucketReturnedReasonCode))) reasons[key] = (reasons[key] ?? 0) + 1;
    }
    lastMs = Math.max(lastMs, settledMs);
    // One deposit has one payer, however many items it paid for.
    const payer = rows.filter(live).map(payerOf).find((k) => k !== null) ?? null;
    if (payer === null) payerUnknown = true;
    else payers.add(payer);
  }

  if (released + returned === 0) return null;
  return {
    window_days: 30,
    environment: "mainnet",
    released,
    returned,
    payers: payerUnknown ? null : payers.size,
    returned_reasons: reasons,
    last_decided_at: new Date(lastMs).toISOString(),
    payer_identity: "unverified",
    about: PROTECT_ORDERS_ABOUT_LINE,
  };
}
