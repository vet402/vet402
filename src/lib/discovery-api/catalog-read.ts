import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { readDescriptionFills } from "./description-fill";
import type { CatalogDiscoveryRow } from "./map-resource";

export type Db = NonNullable<ReturnType<typeof getDb>>;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function uuidArray(ids: readonly string[]) {
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
}

export async function readCatalogDiscoveryRows(db: Db, observatoryIds: readonly string[]): Promise<Map<string, CatalogDiscoveryRow>> {
  const out = new Map<string, CatalogDiscoveryRow>();
  if (observatoryIds.length === 0) return out;
  const raw = await db.execute(sql`
    SELECT e.id::text AS id,
           e.resource_url AS resource_url,
           e.method AS method,
           e.description AS description,
           e.raw_accepts AS raw_accepts,
           e.declared_schema AS declared_schema,
           e.declared_input AS declared_input,
           to_char(e.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_updated
    FROM x402_endpoints e
    WHERE e.id = ANY(${uuidArray(observatoryIds)})
      AND e.status = 'active'::text`);
  for (const r of rowsOf(raw)) {
    const last = typeof r.last_updated === "string" ? r.last_updated : "";
    if (!last) continue;
    out.set(String(r.id), {
      resourceUrl: String(r.resource_url),
      method: typeof r.method === "string" ? r.method : null,
      description: typeof r.description === "string" ? r.description : null,
      rawAccepts: r.raw_accepts,
      declaredSchema: r.declared_schema,
      declaredInput: r.declared_input,
      lastUpdated: last,
    });
  }
  const fills = await readDescriptionFills(db, [...out].map(([id, row]) => ({ id, description: row.description })));
  for (const [id, fill] of fills) out.set(id, { ...out.get(id)!, description: fill.description, descriptionFillSource: fill.source });
  return out;
}
