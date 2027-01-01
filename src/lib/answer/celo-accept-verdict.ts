// ============================================================
// network=eip155:42220 の名指しで、active な Celo 列の行が無く raw_accepts の L1 関門を通る Celo があるとき、
// anchor で decide し scopeOnDeclared と宣言 pay_to の名簿で答える（2027-01-05.1 / r2）。
// 入口: celoAcceptMaterial。
// ============================================================
import { sql } from "drizzle-orm";
import { usageChainOf } from "@/lib/api/decision-usage";
import type { EndpointRef } from "@/lib/resolve/lookup";
import { alternateEndpointRowsForResourceId } from "@/lib/resolve/lookup";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { CELO_ACCEPT_VERDICT_RULES_ROW } from "@/lib/decision/rules-version";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { CDP_BAZAAR_L1_FRESH_HOURS } from "@/lib/observatory/l1-runner";
import { CELO_CAIP2, CELO_CHAIN, declaredPayTosFor } from "@/lib/observatory/x402-payer";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";

export const CELO_NAMED_NETWORK = CELO_CAIP2;

/** L1 候補 SQL と同じ cdp_bazaar の鮮度（時間）。 */
export function catalogFreshForL1Candidate(source: string, lastSeenAt: Date | string | null | undefined, nowMs: number): boolean {
  if (source !== CATALOG_SOURCE) return true;
  if (lastSeenAt == null || lastSeenAt === "") return false;
  const t = typeof lastSeenAt === "string" ? Date.parse(lastSeenAt) : lastSeenAt.getTime();
  if (!Number.isFinite(t)) return false;
  return t > nowMs - CDP_BAZAAR_L1_FRESH_HOURS * 60 * 60 * 1000;
}

export function isCeloNamedNetwork(network: string | null | undefined): boolean {
  return network != null && canonicalNetworkId(network) === CELO_NAMED_NETWORK;
}

/** L1 の Celo 関門を通った accept の payTo（写しを作らず declaredPayTosFor だけ）。 */
export function celoGateDeclaredPayTos(rawAccepts: unknown): string[] {
  return declaredPayTosFor(CELO_CHAIN, rawAccepts);
}

export function resourceRowsIncludeCeloNetworkColumn(rows: readonly { network: string | null }[]): boolean {
  return rows.some((r) => r.network != null && usageChainOf(r.network) === CELO_NAMED_NETWORK);
}

export type CeloAcceptMaterial = {
  anchor: EndpointRef;
  declaredPayTos: readonly string[];
};

export type CeloAcceptCatalogRow = {
  raw_accepts: unknown;
  source: string;
  last_seen_at: string | null;
  network: string | null;
};

async function readCeloAcceptCatalogRow(observatoryId: string): Promise<CeloAcceptCatalogRow | null> {
  const db = getDb();
  if (!db) return null;
  const raw = await db.execute(sql`
    SELECT e.raw_accepts,
           e.source,
           to_char(e.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_seen_at,
           e.network
    FROM x402_endpoints e
    WHERE e.id = ${observatoryId}::uuid
    LIMIT 1`);
  const row = rowsOf(raw)[0];
  if (!row) return null;
  return {
    raw_accepts: row.raw_accepts,
    source: String(row.source ?? ""),
    last_seen_at: typeof row.last_seen_at === "string" ? row.last_seen_at : null,
    network: typeof row.network === "string" ? row.network : null,
  };
}

async function resourceHasCeloNetworkColumn(resourceId: string, primaryObservatoryId: string): Promise<boolean> {
  const siblings = await alternateEndpointRowsForResourceId(resourceId, primaryObservatoryId);
  if (resourceRowsIncludeCeloNetworkColumn(siblings)) return true;
  const row = await readCeloAcceptCatalogRow(primaryObservatoryId);
  return row?.network != null && usageChainOf(row.network) === CELO_NAMED_NETWORK;
}

/**
 * anchor の raw_accepts から Celo で verdict を返してよいか。Celo 名指し以外・関門不合格・Celo 列の行ありは null。
 */
export async function celoAcceptMaterial(
  anchor: EndpointRef,
  askedNetwork: string,
  now: Date,
): Promise<CeloAcceptMaterial | null> {
  if (!isCeloNamedNetwork(askedNetwork)) return null;
  if (now.getTime() < Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc)) return null;
  if (!anchor.resource_id) return null;
  const catalog = await readCeloAcceptCatalogRow(anchor.observatory_id);
  if (!catalog) return null;
  const declaredPayTos = celoGateDeclaredPayTos(catalog.raw_accepts);
  if (declaredPayTos.length === 0) return null;
  if (!catalogFreshForL1Candidate(catalog.source, catalog.last_seen_at, now.getTime())) return null;
  if (await resourceHasCeloNetworkColumn(anchor.resource_id, anchor.observatory_id)) return null;
  return { anchor, declaredPayTos };
}