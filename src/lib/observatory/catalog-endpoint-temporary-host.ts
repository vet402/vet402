// ============================================================
// x402_endpoints.on_temporary_host — トンネル系ホスト判定を同期時に書く（2026-12-18）。
//
// 列は scripts/sql/2026-12-18-endpoint-on-temporary-host.sql。drizzle schema には宣言しない。
// catalog-bazaar-quality.ts と同じく、列が無ければ警告 1 行で飛ばし同期は続ける。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerWarnSafe } from "@/lib/util/log-safe";
import type { ParsedCatalogItem } from "./catalog-source";
import { hostOnTemporaryTunnelHost, temporaryTunnelHostPredicate } from "./catalog-usability";
import { censusHostOfResourceKey } from "./census-host";
import { censusHostSql } from "./retest-sellers-sql";

type Exec = { execute: (query: SQL) => Promise<unknown> };

const CHUNK = 500;

let warnedMissing = false;

export function __resetTemporaryHostWarningForTests(): void {
  warnedMissing = false;
}

export function temporaryHostFlagForResourceKey(resourceKey: string): boolean {
  const host = censusHostOfResourceKey(resourceKey);
  return hostOnTemporaryTunnelHost(host);
}

export type TemporaryHostMetaResult =
  | { status: "written"; rows: number }
  | { status: "skipped_missing_columns" }
  | { status: "nothing_to_write" };

export async function writeEndpointTemporaryHostMeta(
  db: Exec,
  items: readonly ParsedCatalogItem[],
  warn: (line: string) => void = (line) => logServerWarnSafe("observatory.catalog-sync.temporary_host", line),
): Promise<TemporaryHostMetaResult> {
  const byKey = new Map<string, boolean>();
  for (const item of items) {
    if (!item.resourceKey || byKey.has(item.resourceKey)) continue;
    byKey.set(item.resourceKey, temporaryHostFlagForResourceKey(item.resourceKey));
  }
  if (byKey.size === 0) return { status: "nothing_to_write" };
  const list = [...byKey.entries()];
  let rows = 0;
  try {
    for (let i = 0; i < list.length; i += CHUNK) {
      const chunk = list.slice(i, i + CHUNK);
      const values = sql.join(
        chunk.map(([resourceKey, onHost]) => sql`(${resourceKey}::text, ${onHost}::boolean)`),
        sql`, `,
      );
      await db.execute(sql`
        UPDATE x402_endpoints e
        SET on_temporary_host = v.on_host
        FROM (VALUES ${values}) AS v(resource_key, on_host)
        WHERE e.resource_key = v.resource_key`);
      rows += chunk.length;
    }
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    if (!warnedMissing) {
      warnedMissing = true;
      warn(
        "x402_endpoints.on_temporary_host missing, apply scripts/sql/2026-12-18-endpoint-on-temporary-host.sql (sync continues without it)",
      );
    }
    return { status: "skipped_missing_columns" };
  }
  return { status: "written", rows };
}

/** 集計読み取り用。列があればそれを使い、無ければ末尾一致の式に落とす（本番 SQL 適用前も同じ意味）。 */
export async function countEndpointsOnTemporaryHost(
  db: Exec,
  endpointFilter: SQL,
): Promise<number> {
  try {
    const raw = await db.execute(sql`
      SELECT count(*)::int AS n
      FROM x402_endpoints e
      ${endpointFilter} AND e.on_temporary_host IS TRUE
    `);
    const list = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as { n: number }[];
    return Number(list[0]?.n ?? 0);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    const raw = await db.execute(sql`
      SELECT count(*)::int AS n
      FROM x402_endpoints e
      ${endpointFilter}
        AND ${temporaryTunnelHostPredicate(censusHostSql(sql`e.resource_key`))}
    `);
    const list = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as { n: number }[];
    return Number(list[0]?.n ?? 0);
  }
}