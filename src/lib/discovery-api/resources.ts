import type { DeliveryFeedRow } from "@/lib/delivery/sellers-feed";
import { readDeliverySellersFeedSnapshot, type Db as FeedDb } from "@/lib/delivery/sellers-feed";
import { checkFindRows, readChecks, FIND_CHECK_UNREADABLE, type FindRowsChecker } from "@/lib/find/find-checks";
import { readCatalogDiscoveryRows } from "./catalog-read";
import { mapCatalogRowToDiscovery } from "./map-resource";
import type { DiscoveryFilters } from "./query";
import { DISCOVERY_X402_VERSION, type DiscoveryResourcesResponse } from "./x402-types";

export type DiscoveryResourcesInput = {
  limit: number;
  offset: number;
  filters: DiscoveryFilters;
  ignored: { name: string; did_you_mean: string | null }[];
  db: FeedDb;
  readCatalog?: (ids: readonly string[]) => Promise<Map<string, import("./map-resource").CatalogDiscoveryRow>>;
  checkRows?: FindRowsChecker;
  loadSnapshot?: () => Promise<{ as_of: string; rows: DeliveryFeedRow[] }>;
};

export type DiscoveryResourcesResult =
  | { ok: true; body: DiscoveryResourcesResponse & { ignored_query?: DiscoveryResourcesInput["ignored"] } }
  | { ok: false; status: number; body: Record<string, unknown> };

/** Same row set as GET /api/v1/delivery/sellers.json with no filters. */
function deliveryFeedBaseRows(all: DeliveryFeedRow[]): DeliveryFeedRow[] {
  return all;
}

function uniqueEndpoints(rows: DeliveryFeedRow[]): DeliveryFeedRow[] {
  const seen = new Set<string>();
  const out: DeliveryFeedRow[] = [];
  for (const row of rows) {
    if (seen.has(row.endpoint_id)) continue;
    seen.add(row.endpoint_id);
    out.push(row);
  }
  return out;
}

export async function runDiscoveryResources(input: DiscoveryResourcesInput): Promise<DiscoveryResourcesResult> {
  const snapshot = input.loadSnapshot ? await input.loadSnapshot() : await readDeliverySellersFeedSnapshot(input.db);
  const base = uniqueEndpoints(deliveryFeedBaseRows(snapshot.rows));

  const endpointIds = base.map((r) => r.endpoint_id);
  const catalog = input.readCatalog
    ? await input.readCatalog(endpointIds)
    : await readCatalogDiscoveryRows(input.db, endpointIds);

  const candidates: { row: DeliveryFeedRow; catalogId: string }[] = [];
  for (const feedRow of base) {
    const cat = catalog.get(feedRow.endpoint_id);
    if (!cat) continue;
    const probe = mapCatalogRowToDiscovery(
      cat,
      {
        delivered_30d: feedRow.delivered_30d,
        paid_attempts_30d: feedRow.paid_attempts_30d,
        last_delivered_at: feedRow.last_delivered_at_30d,
        record_url: feedRow.record_url,
      },
      input.filters,
    );
    if (probe) candidates.push({ row: feedRow, catalogId: feedRow.endpoint_id });
  }

  const total = candidates.length;
  const pageRows = candidates.slice(input.offset, input.offset + input.limit);

  const checkRows = pageRows.map(({ catalogId, row }) => ({
    observatoryId: catalogId,
    url: row.url,
    method: row.method,
    network: row.listing_network,
  }));

  const checker: FindRowsChecker = input.checkRows ?? checkFindRows;
  let checks: Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>;
  try {
    checks = await readChecks(() =>
      checker(
        checkRows.map((r) => ({ observatoryId: r.observatoryId, url: r.url, method: r.method, network: r.network })),
      ).then((m) => {
        const out = new Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>();
        for (const [id, c] of m) out.set(id, { recommendation: c.recommendation });
        return out;
      }),
    );
  } catch {
    return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
  }

  const items = [];
  for (const { row, catalogId } of pageRows) {
    const cat = catalog.get(catalogId);
    if (!cat) continue;
    const check = checks.get(catalogId);
    const rec = check?.recommendation ?? null;
    if (rec === "BLOCK") continue;
    const mapped = mapCatalogRowToDiscovery(
      cat,
      {
        ...(rec ? { recommendation: rec } : {}),
        delivered_30d: row.delivered_30d,
        paid_attempts_30d: row.paid_attempts_30d,
        last_delivered_at: row.last_delivered_at_30d,
        record_url: row.record_url,
      },
      input.filters,
    );
    if (mapped) items.push(mapped);
  }

  const body: DiscoveryResourcesResponse & { ignored_query?: typeof input.ignored } = {
    x402Version: DISCOVERY_X402_VERSION,
    items,
    pagination: { limit: input.limit, offset: input.offset, total },
    ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
  };
  return { ok: true, body };
}