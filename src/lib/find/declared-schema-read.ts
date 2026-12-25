// call=plain_get のときだけ、候補 id で declared_schema を読む（find SQL は変えない）。
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/find/reads";
import { uuidArray } from "@/lib/find/pay-with";

export function declaredSchemaSql(ids: readonly string[]) {
  const idList = uuidArray(ids);
  return sql`
    SELECT e.id::text AS id, e.declared_schema AS declared_schema
    FROM x402_endpoints e
    WHERE e.id = ANY(${idList})`;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export type DeclaredSchemaReader = (observatoryIds: readonly string[]) => Promise<Map<string, unknown | null>>;

export async function readDeclaredSchemas(db: Db, observatoryIds: readonly string[]): Promise<Map<string, unknown | null>> {
  const out = new Map<string, unknown | null>();
  if (observatoryIds.length === 0) return out;
  const raw = await db.execute(declaredSchemaSql(observatoryIds));
  for (const r of rowsOf(raw)) {
    out.set(String(r.id), (r.declared_schema as unknown) ?? null);
  }
  return out;
}