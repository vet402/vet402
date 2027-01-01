import { sql } from "drizzle-orm";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { getDb } from "@/lib/db/client";
import { hasInstructionText, sellerDescription } from "@/lib/find/seller-text";
import { capL0ResourceDescriptionForMeta } from "@/lib/observatory/l0-resource-description";

export type Db = NonNullable<ReturnType<typeof getDb>>;

export type DescriptionFillSource = "same_url_listing" | "seller_402";

export type DescriptionFillTarget = { id: string; description: string | null };
export type DescriptionFill = { description: string; source: DescriptionFillSource };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function uuidArray(ids: readonly string[]) {
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
}

/** Empty, whitespace-only, or sellerDescription rejects (instruction-only, etc.). */
export function listingDescriptionNeedsFill(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return true;
  if (raw.trim() === "") return true;
  return sellerDescription(raw) === null;
}

/** The first text that passes the seller-text checks, as the checks return it: nothing past what they read is published. */
export function pickFirstSellerDescription(candidates: readonly { description: unknown }[]): string | null {
  for (const c of candidates) {
    const raw = typeof c.description === "string" ? c.description : null;
    if (!raw || raw.trim() === "") continue;
    if (hasInstructionText(raw.slice(0, 8_000))) continue;
    const picked = sellerDescription(raw);
    if (picked !== null) return picked;
  }
  return null;
}

export function pickFirstSellerDescriptionFromL0Meta(values: readonly { resourceDescription: unknown }[]): string | null {
  for (const c of values) {
    if (typeof c.resourceDescription !== "string") continue;
    const capped = capL0ResourceDescriptionForMeta(c.resourceDescription);
    if (!capped || hasInstructionText(capped)) continue;
    const picked = sellerDescription(capped);
    if (picked !== null) return picked;
  }
  return null;
}

async function readSameUrlDescriptions(db: Db, ids: readonly string[]): Promise<Map<string, string[]>> {
  const byTarget = new Map<string, string[]>();
  // endpoint_hash is the indexed hash of the canonical URL. It narrows the rows, and resource_url decides.
  const raw = await db.execute(sql`
    SELECT n.id::text AS target_id, c.description AS candidate_description
    FROM x402_endpoints n
    JOIN x402_endpoints c
      ON c.endpoint_hash = n.endpoint_hash
     AND c.resource_url = n.resource_url
     AND c.id <> n.id
     AND c.status = 'active'::text
     AND c.description IS NOT NULL
    WHERE n.id = ANY(${uuidArray(ids)})
    ORDER BY n.id, (c.method IS NOT DISTINCT FROM n.method) DESC, c.last_seen_at DESC NULLS LAST, c.id DESC`);
  for (const r of rowsOf(raw)) {
    if (typeof r.candidate_description !== "string") continue;
    const list = byTarget.get(String(r.target_id)) ?? [];
    list.push(r.candidate_description);
    byTarget.set(String(r.target_id), list);
  }
  return byTarget;
}

async function readLatestL0ResourceDescriptions(db: Db, endpointIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (endpointIds.length === 0) return out;
  const raw = await db.execute(sql`
    SELECT DISTINCT ON (p.endpoint_id)
           p.endpoint_id::text AS endpoint_id,
           p.raw_response_meta->>'resourceDescription' AS resource_description
    FROM x402_l0_probes p
    WHERE p.endpoint_id = ANY(${uuidArray(endpointIds)})
      AND p.probed_at >= now() - interval '30 days'
      AND jsonb_typeof(p.raw_response_meta) = 'object'
      AND jsonb_typeof(p.raw_response_meta->'resourceDescription') = 'string'
      AND length(trim(coalesce(p.raw_response_meta->>'resourceDescription', ''))) > 0
    ORDER BY p.endpoint_id, p.probed_at DESC, p.id DESC`);
  for (const r of rowsOf(raw)) {
    const id = String(r.endpoint_id);
    if (typeof r.resource_description === "string") out.set(id, r.resource_description);
  }
  return out;
}

/**
 * Seller descriptions for the rows that have none, by row id. Reads nothing when every row has one, and writes nothing.
 * A failed read leaves the descriptions empty, because the listing is still right without them.
 */
export async function readDescriptionFills(db: Db, targets: readonly DescriptionFillTarget[]): Promise<Map<string, DescriptionFill>> {
  const needs = targets.filter((t) => listingDescriptionNeedsFill(t.description)).map((t) => t.id);
  if (needs.length === 0) return new Map();
  try {
    return await fillsFor(db, needs);
  } catch (error) {
    logServerErrorSafe("discovery.description-fill", error);
    return new Map();
  }
}

async function fillsFor(db: Db, needs: readonly string[]): Promise<Map<string, DescriptionFill>> {
  const out = new Map<string, DescriptionFill>();
  const sameUrl = await readSameUrlDescriptions(db, needs);
  for (const id of needs) {
    const text = pickFirstSellerDescription((sameUrl.get(id) ?? []).map((description) => ({ description })));
    if (text !== null) out.set(id, { description: text, source: "same_url_listing" });
  }
  const left = needs.filter((id) => !out.has(id));
  if (left.length === 0) return out;
  const fromL0 = await readLatestL0ResourceDescriptions(db, left);
  for (const id of left) {
    const text = pickFirstSellerDescriptionFromL0Meta([{ resourceDescription: fromL0.get(id) }]);
    if (text !== null) out.set(id, { description: text, source: "seller_402" });
  }
  return out;
}

/** The same rows, with the missing seller descriptions put in. Used by find, which does not name the source. */
export async function withFilledDescriptions<T extends { observatoryId: string; description: string | null }>(
  db: Db,
  listings: T[],
): Promise<T[]> {
  const fills = await readDescriptionFills(
    db,
    listings.map((l) => ({ id: l.observatoryId, description: l.description })),
  );
  return listings.map((l) => {
    const fill = fills.get(l.observatoryId);
    return fill ? { ...l, description: fill.description } : l;
  });
}
