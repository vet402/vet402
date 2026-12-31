// ============================================================
// Precomputed ALLOW pool for verdict alternatives (F19). Built from the same
// 30-day window SQL as the delivery feed, cached separately so check/decide
// paths only read memory.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import {
  assembleSellerFacts,
  l1CountsOf,
  l1NotCountedOf,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import { purchaseInputFromL1WindowRow } from "@/lib/decision/l1-window-purchases";
import { isDelivered } from "@/lib/observatory/delivery";
import { toCaip2 } from "@/lib/observatory/chains";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { groupFeedWindowRows, loadFeedWindowRows, type Db as FeedDb } from "@/lib/delivery/sellers-feed";
import { declarationHashOfStored, keysForListing } from "./match";
import { inputShapeHash } from "./input-shape";
import { VERDICT_ALTERNATIVES_WINDOW_DAYS, type VerdictAlternativesIndex, type VerdictAlternativesIndexRow } from "./types";

type Db = NonNullable<ReturnType<typeof getDb>>;

/**
 * Memory guard only. 2026-12-07: 1200 cut the pool to the alphabetically first half (about 2500
 * delivered ALLOW sellers, most with one delivery), so later hosts were never offered.
 */
export const MAX_INDEX_ROWS = 10_000;

/** Delivered count, then latest delivery, then URL, then endpointId (same order as rank.ts), cut at the memory guard. */
export function capIndexRows(rows: VerdictAlternativesIndexRow[], max: number = MAX_INDEX_ROWS): VerdictAlternativesIndexRow[] {
  const sorted = [...rows].sort((a, b) => {
    const ca = Number.isFinite(a.deliveredCount) ? a.deliveredCount : 0;
    const cb = Number.isFinite(b.deliveredCount) ? b.deliveredCount : 0;
    if (cb !== ca) return cb - ca;
    const ta = Date.parse(a.lastDeliveredAt);
    const tb = Date.parse(b.lastDeliveredAt);
    const fa = Number.isFinite(ta) ? ta : 0;
    const fb = Number.isFinite(tb) ? tb : 0;
    if (fb !== fa) return fb - fa;
    const url = a.resourceUrl.localeCompare(b.resourceUrl);
    if (url !== 0) return url;
    return a.endpointId.localeCompare(b.endpointId);
  });
  return sorted.slice(0, max);
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v) as unknown;
      return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

async function recentProbesByEndpoint(db: Db, endpointIds: string[]): Promise<Map<string, ProbeInput[]>> {
  const out = new Map<string, ProbeInput[]>();
  if (endpointIds.length === 0) return out;
  const idList = sql.join(endpointIds.map((id) => sql`${id}::uuid`), sql`, `);
  const raw = await db.execute(sql`
    WITH ranked AS (
      SELECT endpoint_id::text AS endpoint_id, id, verdict, probed_at, dialect, fail_reason,
             price_consistent, metadata_consistent,
             row_number() OVER (PARTITION BY endpoint_id ORDER BY probed_at DESC, id DESC) AS rn
      FROM x402_l0_probes
      WHERE endpoint_id IN (${idList}) AND probed_at > now() - interval '30 days'
    )
    SELECT endpoint_id, verdict, to_char(probed_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS probed_at,
           dialect, fail_reason, price_consistent, metadata_consistent
    FROM ranked
    WHERE rn <= 2
    ORDER BY endpoint_id, probed_at DESC, id DESC
  `);
  for (const r of rowsOf(raw)) {
    const id = String(r.endpoint_id);
    const probe: ProbeInput = {
      probedAt: String(r.probed_at),
      verdict: String(r.verdict),
      dialect: str(r.dialect),
      failReason: str(r.fail_reason),
      // Same mapping as loadSellerFacts (x402_l0_probes has no price or pay_to columns).
      priceAmount: r.price_consistent === false ? "changed" : "declared",
      priceAsset: null,
      payTo: r.metadata_consistent === false ? "changed" : "declared",
    };
    const list = out.get(id) ?? [];
    list.push(probe);
    out.set(id, list);
  }
  return out;
}

/**
 * Same hash as facts.l2.declaration_hash in seller-facts.ts: sha256 of JSON.stringify(declared_schema).
 * Read only for indexed (ALLOW, delivered) rows. The schema itself is hashed and dropped, never cached.
 */
async function fullDeclarationHashes(
  db: Db,
  endpointIds: string[],
  methods: Map<string, string | null>,
): Promise<Map<string, { schemaHash: string; inputShapeHash: string | null; payTo: string | null }>> {
  const out = new Map<string, { schemaHash: string; inputShapeHash: string | null; payTo: string | null }>();
  for (let i = 0; i < endpointIds.length; i += 500) {
    const chunk = endpointIds.slice(i, i + 500);
    if (chunk.length === 0) continue;
    const idList = sql.join(chunk.map((id) => sql`${id}::uuid`), sql`, `);
    const raw = await db.execute(sql`
      SELECT id::text AS endpoint_id, declared_schema, pay_to
      FROM x402_endpoints
      WHERE id IN (${idList})
    `);
    for (const r of rowsOf(raw)) {
      const id = String(r.endpoint_id);
      const payTo = str(r.pay_to);
      let schemaHash = "";
      let inputShape: string | null = null;
      if (r.declared_schema !== null && r.declared_schema !== undefined) {
        schemaHash = declarationHashOfStored(r.declared_schema);
        inputShape = inputShapeHash(r.declared_schema, methods.get(id) ?? null);
      }
      out.set(id, { schemaHash, inputShapeHash: inputShape, payTo });
    }
  }
  return out;
}

function deliveredCountAndLast(purchases: PurchaseInput[]): { count: number; lastAt: string | null } {
  let count = 0;
  let lastAt: string | null = null;
  for (const p of purchases) {
    if (!isDelivered(p)) continue;
    count++;
    if (lastAt === null || p.attemptedAt > lastAt) lastAt = p.attemptedAt;
  }
  return { count, lastAt };
}

function recommendationForEndpoint(
  probes: ProbeInput[],
  purchases: PurchaseInput[],
  declaredSchema: unknown,
  method: string | null,
  declaredInput: unknown,
): "ALLOW" | "WARN" | "BLOCK" {
  const lastAttemptAt = purchases[0]?.attemptedAt ?? null;
  const lastSigned = purchases.find((p) => p.txHash)?.attemptedAt ?? null;
  const factsInput = {
    probes,
    l0VerdictsBeforeWindow: [] as string[],
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [] as string[],
    declaredSchema,
    method,
    declaredInput,
    lastAttemptAt,
    lastSignedAttemptAt: lastSigned,
    lastDeliveredAt: deliveredCountAndLast(purchases).lastAt,
    lastDeliveryOutsideWindow: null,
  };
  const l1Timeline = l1TimelineOf(factsInput);
  const l1NotCounted = l1NotCountedOf(factsInput);
  const facts = assembleSellerFacts(factsInput, { l1Timeline });
  return decidePayer(facts, {
    allowWithoutL1: false,
    operatorBlacklist: false,
    dataDepth: "moderate",
    l1Timeline,
    l1NotCounted,
  }).recommendation;
}

export async function readVerdictAlternativesIndex(db: FeedDb): Promise<VerdictAlternativesIndex> {
  const asOf = new Date().toISOString();
  const { flat } = await loadFeedWindowRows(db);
  const { byEp, sidesMap } = groupFeedWindowRows(flat);
  const endpointIds = [...byEp.keys()];
  const probesMap = await recentProbesByEndpoint(db, endpointIds);

  const rows: VerdictAlternativesIndexRow[] = [];
  const methods = new Map<string, string | null>();
  for (const [endpointId, { meta, purchases: pRows }] of byEp) {
    const sides = sidesMap.get(endpointId);
    const purchases: PurchaseInput[] = pRows.map((r) => purchaseInputFromL1WindowRow(r, sides));
    const resourceUrl = String(meta.resource_url);
    const declaredSchema = meta.declared_schema_min ?? null;
    const method = str(meta.method);
    const declaredInput = meta.declared_input ?? null;
    // Same all-chain counts as a sellers.json row would use before per-chain split (delivered_30d, last_delivered_at_30d).
    const counts = l1CountsOf(purchases, {
      declaredSchema: asRecord(declaredSchema),
      method,
      declaredInput: asRecord(declaredInput),
    });
    const count = counts.delivered;
    const lastAt = counts.last_delivered_at;
    if (count < 1 || !lastAt) continue;
    const recommendation = recommendationForEndpoint(
      probesMap.get(endpointId) ?? [],
      purchases,
      asRecord(declaredSchema),
      method,
      asRecord(declaredInput),
    );
    if (recommendation !== "ALLOW") continue;

    const netRaw = str(meta.network);
    // schemaHash is filled below from the full declared_schema (declared_schema_min is a lossy
    // summary and would make unrelated listings look the same).
    const { categoryKey } = keysForListing(resourceUrl, null);
    const schemaHash: string | null = null;
    methods.set(endpointId, method);
    rows.push({
      endpointId,
      host: sellerHostOfResourceKey(normalizeResourceKey(resourceUrl)),
      resourceUrl,
      network: netRaw === null ? null : (toCaip2(netRaw) ?? netRaw),
      deliveredCount: count,
      lastDeliveredAt: lastAt,
      recommendation,
      schemaHash,
      categoryKey,
      inputShapeHash: null,
      payTo: null,
    });
  }

  const kept = capIndexRows(rows);
  const fullHashes = await fullDeclarationHashes(
    db,
    kept.map((r) => r.endpointId),
    methods,
  );
  for (const r of kept) {
    const h = fullHashes.get(r.endpointId);
    r.schemaHash = h?.schemaHash ? h.schemaHash : null;
    r.inputShapeHash = h?.inputShapeHash ?? null;
    r.payTo = h?.payTo ?? null;
  }

  return {
    asOf,
    windowDays: VERDICT_ALTERNATIVES_WINDOW_DAYS,
    rows: kept,
  };
}
