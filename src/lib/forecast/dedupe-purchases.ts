import { compareText } from "./compare.js";
import type { PurchaseRow } from "./types.js";

function isSettledWithBody(row: PurchaseRow): boolean {
  return row.status === "settled" && typeof row.full_body === "string" && row.full_body.length > 0;
}

/** Earliest settled row per seller_request_id; chosen before reading bodies. */
export function dedupePurchaseRows(rows: readonly PurchaseRow[]): {
  kept: PurchaseRow[];
  dropped_duplicate_id: string[];
} {
  const byId = new Map<string, PurchaseRow[]>();
  for (const row of rows) {
    if (typeof row.seller_request_id !== "string") continue;
    const list = byId.get(row.seller_request_id) ?? [];
    list.push(row);
    byId.set(row.seller_request_id, list);
  }
  const kept: PurchaseRow[] = [];
  const dropped_duplicate_id: string[] = [];
  const ids = [...byId.keys()].sort();
  for (const id of ids) {
    const list = byId.get(id)!;
    if (list.length === 1) {
      kept.push(list[0]!);
      continue;
    }
    dropped_duplicate_id.push(id);
    const settled = list.filter(isSettledWithBody);
    const pick =
      settled.length > 0
        ? settled.reduce((a, b) => (a.attempted_at_ms <= b.attempted_at_ms ? a : b))
        : list.reduce((a, b) => (a.attempted_at_ms <= b.attempted_at_ms ? a : b));
    kept.push(pick);
  }
  kept.sort((a, b) => {
    const c = compareText(a.seller_request_id, b.seller_request_id);
    if (c !== 0) return c;
    return a.attempted_at_ms - b.attempted_at_ms;
  });
  return { kept, dropped_duplicate_id };
}