import { affiliatedListsForRequest } from "@/lib/protect/request-evidence";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { aggregateProtectOrdersPublic } from "./aggregate";
import { protectOutcomesPublicEnabled } from "./config";
import { loadSellerProtectOutcomes } from "./outcomes-load";
import type { ProtectOrdersPublic } from "./types";

/** Null when the switch is off, when there is nothing to show and when any read fails. Never throws: the page and the tool answer without it. */
export async function loadProtectOrdersForHost(host: string, observedAt = new Date()): Promise<ProtectOrdersPublic | null> {
  if (!protectOutcomesPublicEnabled()) return null;
  try {
    const outcomes = await loadSellerProtectOutcomes(host, observedAt);
    if (!outcomes || outcomes.truncated) {
      logServerErrorSafe("protect-orders.load", outcomes ? "row_cap" : "outcomes_unavailable");
      return null;
    }
    if (outcomes.rows.length === 0) return null;
    const affiliatedLists = await affiliatedListsForRequest();
    if (!affiliatedLists.ok) logServerErrorSafe("protect-orders.load", "own_list_unreadable");
    return aggregateProtectOrdersPublic({ host, rows: outcomes.rows, payerByUnitKey: outcomes.payerByUnitKey, affiliatedLists, observedAt });
  } catch (error) {
    logServerErrorSafe("protect-orders.load", error);
    return null;
  }
}
