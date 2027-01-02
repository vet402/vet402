import { compareText } from "./compare.js";
import type { PurchaseRow, SkippedPurchase } from "./types.js";

/** 0 is a paid row that can be scored, and only those compete on time. */
function rank(row: PurchaseRow): number {
  return row.status === "settled" && typeof row.full_body === "string" && Number.isInteger(row.attempted_at_ms) ? 0 : 1;
}

/** A total order, so the input order never decides. Equal times fall back to the fingerprint and the transaction. */
function comparePaid(a: PurchaseRow, b: PurchaseRow): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (rank(a) === 0 && a.attempted_at_ms !== b.attempted_at_ms) return a.attempted_at_ms - b.attempted_at_ms;
  return compareText(JSON.stringify([a.response_sha256, a.tx_hash, a.status]), JSON.stringify([b.response_sha256, b.tx_hash, b.status]));
}

/** Earliest paid row per seller_request_id, chosen before any forecast is read. */
export function dedupePurchaseRows(rows: readonly unknown[]): {
  kept: PurchaseRow[];
  dropped_duplicate_id: string[];
  skipped: SkippedPurchase[];
} {
  const byId = new Map<string, PurchaseRow[]>();
  const skipped: SkippedPurchase[] = [];
  for (const raw of rows) {
    if (typeof raw !== "object" || raw === null) {
      skipped.push({ seller_request_id: "", reason: "row_invalid" });
      continue;
    }
    const row = raw as PurchaseRow;
    if (typeof row.seller_request_id !== "string") {
      skipped.push({ seller_request_id: "", reason: "id_invalid" });
      continue;
    }
    const list = byId.get(row.seller_request_id) ?? [];
    list.push(row);
    byId.set(row.seller_request_id, list);
  }
  const ids = [...byId.keys()].sort(compareText);
  return {
    kept: ids.map((id) => byId.get(id)!.reduce((a, b) => (comparePaid(a, b) <= 0 ? a : b))),
    dropped_duplicate_id: ids.filter((id) => byId.get(id)!.length > 1),
    skipped,
  };
}
