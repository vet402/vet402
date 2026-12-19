import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";
import type { ProtectOutcomeRow, PayerResolution } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { mapRow } from "@/lib/protect/outcomes-read-map";

export type Db = NonNullable<ReturnType<typeof getDb>>;

/** In-memory scope for tests and batch find (spec 3.1: same resource URL). */
export function filterProtectRowsForResourceKey(
  rows: readonly ProtectOutcomeRow[],
  resourceKey: string,
): ProtectOutcomeRow[] {
  const want = resourceKey.trim().toLowerCase();
  if (!want) return [];
  return rows.filter((r) => r.origin.trim().toLowerCase() === want);
}

export async function loadProtectOutcomesForResourceKey(db: Db, resourceKey: string): Promise<ProtectOutcomeRow[]> {
  const raw = await db.execute(sql`
    SELECT idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
           capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
    FROM protect_outcomes
    WHERE lower(origin) = lower(${resourceKey})
      AND decided_at > now() - interval '30 days'
  `);
  return rowsOf<Record<string, unknown>>(raw)
    .map(mapRow)
    .filter((r) => isProtectAggregateChain(r.chain));
}

/** @deprecated Prefer loadProtectOutcomesForResourceKey (resource URL unit). */
export async function loadProtectOutcomesForOrigin(db: Db, originKey: string): Promise<ProtectOutcomeRow[]> {
  const raw = await db.execute(sql`
    SELECT idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
           capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
    FROM protect_outcomes
    WHERE lower(origin) = lower(${originKey})
      AND decided_at > now() - interval '30 days'
  `);
  return rowsOf<Record<string, unknown>>(raw)
    .map(mapRow)
    .filter((r) => isProtectAggregateChain(r.chain));
}

export async function loadProtectOutcomesForReceiver(db: Db, receiver: string): Promise<ProtectOutcomeRow[]> {
  const lower = receiver.trim().toLowerCase();
  const raw = await db.execute(sql`
    SELECT idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
           capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
    FROM protect_outcomes
    WHERE lower(receiver) = ${lower}
      AND decided_at > now() - interval '30 days'
  `);
  return rowsOf<Record<string, unknown>>(raw)
    .map(mapRow)
    .filter((r) => isProtectAggregateChain(r.chain));
}

export async function loadProtectOutcomesForResourceKeys(
  db: Db,
  resourceKeys: readonly string[],
): Promise<Map<string, ProtectOutcomeRow[]>> {
  const keys = [...new Set(resourceKeys.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  const out = new Map<string, ProtectOutcomeRow[]>();
  for (const k of keys) out.set(k, []);
  if (keys.length === 0) return out;
  const raw = await db.execute(sql`
    SELECT idempotency_key, payment_info_hash, item_index, lane, amount, verdict, reason_codes,
           capture_tx_hash, void_tx_hash, decided_at, affiliated, origin, receiver, chain
    FROM protect_outcomes
    WHERE lower(origin) IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})
      AND decided_at > now() - interval '30 days'
  `);
  for (const r of rowsOf<Record<string, unknown>>(raw)) {
    const row = mapRow(r);
    if (!isProtectAggregateChain(row.chain)) continue;
    const key = row.origin.toLowerCase();
    const list = out.get(key);
    if (list) list.push(row);
  }
  return out;
}

/** @deprecated Prefer loadProtectOutcomesForResourceKeys. */
export async function loadProtectOutcomesForOrigins(
  db: Db,
  originKeys: readonly string[],
): Promise<Map<string, ProtectOutcomeRow[]>> {
  return loadProtectOutcomesForResourceKeys(db, originKeys);
}

export async function loadPayerResolutionsForRows(
  db: Db,
  rows: readonly ProtectOutcomeRow[],
): Promise<Map<string, PayerResolution>> {
  if (rows.length === 0) return new Map();
  const hashes = [...new Set(rows.map((r) => r.paymentInfoHash.toLowerCase()))];
  const raw = await db.execute(sql`
    SELECT po.payment_info_hash, po.item_index, p.payer_key, p.resolution, po.amount
    FROM protect_outcomes po
    LEFT JOIN protect_outcome_payers_internal p ON p.outcome_id = po.id
    WHERE lower(po.payment_info_hash) IN (${sql.join(hashes.map((h) => sql`${h}`), sql`, `)})
  `);
  const payers = new Map<string, PayerResolution>();
  for (const r of rowsOf<Record<string, unknown>>(raw)) {
    const paymentInfoHash = String(r.payment_info_hash);
    const itemIndex =
      r.item_index === null || r.item_index === undefined ? null : Number(r.item_index);
    const unitKey = normalizedUnitKey(paymentInfoHash, itemIndex);
    let amountAtomic = 0n;
    try {
      amountAtomic = BigInt(String(r.amount));
    } catch {
      continue;
    }
    const resolution = r.resolution ? String(r.resolution) : null;
    const payerKey = r.payer_key ? String(r.payer_key) : null;
    const unresolved = resolution === "unresolved" || payerKey === "unresolved" || !payerKey;
    payers.set(unitKey, {
      payerKey: unresolved ? null : payerKey,
      unresolved,
      amountAtomic,
    });
  }
  return payers;
}