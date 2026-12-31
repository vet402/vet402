import type { DeliveryFeedRow } from "@/lib/delivery/sellers-feed";
import { readDeliverySellersFeedSnapshot, type Db as FeedDb } from "@/lib/delivery/sellers-feed";
import {
  checkFindRows,
  readChecks,
  FIND_CHECK_UNREADABLE,
  FindCheckUnreadableError,
  type FindRowsChecker,
} from "@/lib/find/find-checks";
import { readCatalogDiscoveryRows } from "./catalog-read";
import { passesFindDeliveredRate, readEndpointFindDeliveryStats } from "./find-eligibility";
import { mapCatalogRowToDiscovery } from "./map-resource";
import type { DiscoveryFilters } from "./query";
import { getDiscoveryResourcesIndexCached, type DiscoveryResourcesIndex } from "./resources-cache";
import { fitDiscoveryResourcesPage } from "./response-bytes";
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
  readFindStats?: (ids: readonly string[]) => Promise<Map<string, import("./find-eligibility").EndpointFindDeliveryStats>>;
};

export type DiscoveryResourcesResult =
  | { ok: true; body: DiscoveryResourcesResponse & { ignored_query?: DiscoveryResourcesInput["ignored"]; partialResults?: boolean } }
  | { ok: false; status: number; body: Record<string, unknown> };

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

async function buildDiscoveryResourcesIndex(
  input: DiscoveryResourcesInput,
  snapshot: { as_of: string; rows: DeliveryFeedRow[] },
): Promise<DiscoveryResourcesIndex> {
  const base = uniqueEndpoints(snapshot.rows);
  const endpointIds = base.map((r) => r.endpoint_id);
  const findStats = input.readFindStats
    ? await input.readFindStats(endpointIds)
    : await readEndpointFindDeliveryStats(input.db, endpointIds);

  const eligibleRows: DeliveryFeedRow[] = [];
  for (const row of base) {
    const stats = findStats.get(row.endpoint_id);
    if (!stats || !passesFindDeliveredRate(stats)) continue;
    eligibleRows.push(row);
  }

  const catalog = input.readCatalog
    ? await input.readCatalog(eligibleRows.map((r) => r.endpoint_id))
    : await readCatalogDiscoveryRows(
        input.db,
        eligibleRows.map((r) => r.endpoint_id),
      );

  const mappedCandidates: { row: DeliveryFeedRow; catalogId: string }[] = [];
  for (const feedRow of eligibleRows) {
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
    if (probe) mappedCandidates.push({ row: feedRow, catalogId: feedRow.endpoint_id });
  }

  const checkRows = mappedCandidates.map(({ catalogId, row }) => ({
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
    throw new FindCheckUnreadableError();
  }

  const items = [];
  for (const { row, catalogId } of mappedCandidates) {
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

  return { as_of: snapshot.as_of, items };
}

export async function runDiscoveryResources(input: DiscoveryResourcesInput): Promise<DiscoveryResourcesResult> {
  const snapshot = input.loadSnapshot ? await input.loadSnapshot() : await readDeliverySellersFeedSnapshot(input.db);
  let index: DiscoveryResourcesIndex;
  try {
    index = await getDiscoveryResourcesIndexCached(snapshot, (snap) => buildDiscoveryResourcesIndex(input, snap));
  } catch (e) {
    if (e instanceof FindCheckUnreadableError) {
      return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
    }
    throw e;
  }

  const total = index.items.length;
  const pageSlice = index.items.slice(input.offset, input.offset + input.limit);
  const pagination = { limit: input.limit, offset: input.offset, total };
  const extra = {
    ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
  };
  const fitted = fitDiscoveryResourcesPage([...pageSlice], pagination, extra);
  const partialResults = fitted.items.length < pageSlice.length;

  const body: DiscoveryResourcesResponse & { ignored_query?: typeof input.ignored; partialResults?: boolean } = {
    ...fitted,
    x402Version: DISCOVERY_X402_VERSION,
    ...(partialResults ? { partialResults: true } : {}),
  };
  return { ok: true, body };
}
