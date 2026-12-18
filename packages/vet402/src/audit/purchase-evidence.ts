import { PURCHASE_COUNTS_BY_FIX_KEY, PURCHASE_COUNTS_FETCHED_AT } from "./purchase-counts.generated.js";
import type { AuditRuleMeta } from "./catalog.js";

const FIX_FIRST = "https://vet402.com/sellers/fix-first";

export function purchaseEvidenceForRule(meta: AuditRuleMeta): string | undefined {
  const key = meta.fixFirstKey;
  if (!key) return undefined;
  const url = `${FIX_FIRST}#${key}`;
  const count = PURCHASE_COUNTS_BY_FIX_KEY[key];
  if (typeof count === "number" && count > 0) {
    return `vet402 paid purchases with a related failure: ${count} listings on the public fix-first board (as of ${PURCHASE_COUNTS_FETCHED_AT ?? "unknown"}). ${url}`;
  }
  return `Related paid failures on the public fix-first board: ${url}`;
}