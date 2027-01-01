import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import type { ProtectOutcomeRow, PayerResolution } from "@/lib/protect/evidence";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";
import { loadPayerResolutionsForRows } from "@/lib/protect/outcomes-read";
import { mapRow } from "@/lib/protect/outcomes-read-map";
import { rowsOf } from "@/lib/settlements/upsert";
import { PROTECT_ORDERS_WINDOW_MS } from "./aggregate";
import { outcomeOriginMatchesSellerHost } from "./origin";

/** The most settled orders one host can have in the window before its totals are left out. */
export const SELLER_ORDERS_MAX = 2000;

type SellerOutcomes = { rows: ProtectOutcomeRow[]; payerByUnitKey: Map<string, PayerResolution>; truncated: boolean };
type Settlement = { hash: string; chain: string; origin: string };

/**
 * Every row of each order that settled at one host in the last 30 days, or null when unreadable. The orders are chosen by
 * their settlement, then read whole, so an older judge row or a row with vet402's own mark is never missing from its order.
 * The query takes any origin that names the host. The totals' own host and network rules then pick from it, so an origin
 * they count is never lost here, and one they leave out never uses up the limit.
 */
export async function loadSellerProtectOutcomes(host: string, observedAt: Date): Promise<SellerOutcomes | null> {
  const db = getDb();
  if (!db) return null;
  const until = observedAt.toISOString();
  const from = new Date(observedAt.getTime() - PROTECT_ORDERS_WINDOW_MS).toISOString();
  try {
    const settled = await db.execute(sql`
      SELECT DISTINCT lower(payment_info_hash) AS hash, chain, origin
      FROM protect_outcomes
      WHERE decided_at BETWEEN ${from}::timestamptz AND ${until}::timestamptz
        AND (capture_tx_hash IS NOT NULL OR void_tx_hash IS NOT NULL)
        AND lane <> 'anvil'
        AND position(${host.trim().toLowerCase()} IN lower(origin)) > 0
    `);
    const counted = rowsOf<Settlement>(settled).filter((r) => isProtectAggregateChain(r.chain) && outcomeOriginMatchesSellerHost(r.origin, host));
    const hashes = [...new Set(counted.map((r) => r.hash))];
    const truncated = hashes.length > SELLER_ORDERS_MAX;
    if (truncated || hashes.length === 0) return { rows: [], payerByUnitKey: new Map(), truncated };
    const raw = await db.execute(sql`
      SELECT idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
             capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
      FROM protect_outcomes
      WHERE lower(payment_info_hash) IN (${sql.join(hashes.map((h) => sql`${h}`), sql`, `)})
      ORDER BY decided_at DESC, id DESC
    `);
    const rows = rowsOf<Record<string, unknown>>(raw).map(mapRow);
    return { rows, payerByUnitKey: await loadPayerResolutionsForRows(db, rows), truncated };
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}
