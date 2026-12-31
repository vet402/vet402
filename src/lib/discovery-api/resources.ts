import type { DeliveryFeedRow } from "@/lib/delivery/sellers-feed";
import { type Db as FeedDb } from "@/lib/delivery/sellers-feed";
import { getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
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
import { LEGACY_MAX_RESOURCES_LIMIT } from "./query";
import {
  getDiscoveryResourcesColumnCached,
  type DiscoveryColumnEntry,
  type DiscoveryResourcesColumn,
} from "./resources-column-cache";
import { DISCOVERY_RESOURCES_MAX_BODY_BYTES, fitDiscoveryResourcesPage } from "./response-bytes";
import { DISCOVERY_X402_VERSION, type DiscoveryResource, type DiscoveryResourcesResponse } from "./x402-types";
import {
  getDiscoveryVerdictsStore,
  isFreshDiscoveryVerdicts,
  parseDiscoveryVerdictsValue,
  type DiscoveryVerdictCode,
  type DiscoveryVerdictsStore,
} from "./verdicts-store";

export const DISCOVERY_RESOURCES_CHECK_BATCH_SIZE = 25;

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
  verdictsStore?: DiscoveryVerdictsStore;
  nowMs?: number;
};

export type DiscoveryResourcesResult =
  | {
      ok: true;
      body: DiscoveryResourcesResponse & {
        ignored_query?: DiscoveryResourcesInput["ignored"];
        partialResults?: boolean;
        verdicts_as_of?: string;
      };
    }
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

function newestLastDeliveredAt(rows: DeliveryFeedRow[], endpointId: string): string | null {
  let best: string | null = null;
  for (const row of rows) {
    if (row.endpoint_id !== endpointId) continue;
    const t = row.last_delivered_at_30d;
    if (!t) continue;
    if (!best || t > best) best = t;
  }
  return best;
}

export async function buildDiscoveryResourcesColumnEntries(
  input: Pick<DiscoveryResourcesInput, "db" | "readCatalog" | "readFindStats" | "loadSnapshot">,
  snapshot: { as_of: string; rows: DeliveryFeedRow[] },
): Promise<DiscoveryResourcesColumn> {
  const base = uniqueEndpoints(snapshot.rows);
  const endpointIds = base.map((r) => r.endpoint_id);
  const findStats = input.readFindStats
    ? await input.readFindStats(endpointIds)
    : await readEndpointFindDeliveryStats(input.db, endpointIds);

  const eligible: DeliveryFeedRow[] = [];
  for (const row of base) {
    const stats = findStats.get(row.endpoint_id);
    if (!stats || !passesFindDeliveredRate(stats)) continue;
    eligible.push(row);
  }

  const catalog = input.readCatalog
    ? await input.readCatalog(eligible.map((r) => r.endpoint_id))
    : await readCatalogDiscoveryRows(
        input.db,
        eligible.map((r) => r.endpoint_id),
      );

  const entries: DiscoveryColumnEntry[] = [];
  for (const feedRow of eligible) {
    const stats = findStats.get(feedRow.endpoint_id)!;
    const cat = catalog.get(feedRow.endpoint_id);
    if (!cat) continue;
    const vet402 = {
      delivered_30d: stats.delivered30d,
      paid_attempts_30d: stats.paidAttempts30d,
      last_delivered_at: newestLastDeliveredAt(snapshot.rows, feedRow.endpoint_id),
      record_url: feedRow.record_url,
    };
    const preview = mapCatalogRowToDiscovery(cat, vet402, {});
    if (!preview) continue;
    entries.push({
      endpointId: feedRow.endpoint_id,
      url: cat.resourceUrl,
      method: (cat.method ?? feedRow.method).trim().toUpperCase(),
      network: preview.accepts[0]!.network,
      catalog: cat,
      vet402,
    });
  }

  return { as_of: snapshot.as_of, entries };
}

async function buildDiscoveryResourcesColumn(
  input: DiscoveryResourcesInput,
  snapshot: { as_of: string; rows: DeliveryFeedRow[] },
): Promise<DiscoveryResourcesColumn> {
  return buildDiscoveryResourcesColumnEntries(input, snapshot);
}

function filteredColumnEntries(entries: readonly DiscoveryColumnEntry[], filters: DiscoveryFilters): DiscoveryColumnEntry[] {
  const out: DiscoveryColumnEntry[] = [];
  for (const entry of entries) {
    if (mapCatalogRowToDiscovery(entry.catalog, entry.vet402, filters)) out.push(entry);
  }
  return out;
}

function entriesAfterPrecomputedVerdicts(
  entries: readonly DiscoveryColumnEntry[],
  verdicts: Record<string, DiscoveryVerdictCode>,
): DiscoveryColumnEntry[] {
  const out: DiscoveryColumnEntry[] = [];
  for (const entry of entries) {
    const code = verdicts[entry.endpointId];
    if (code === undefined || code === "BLOCK") continue;
    out.push(entry);
  }
  return out;
}

function vet402FromVerdict(code: DiscoveryVerdictCode): { recommendation?: "ALLOW" | "WARN" | "BLOCK" } {
  if (code === "NONE") return {};
  return { recommendation: code };
}

async function checkPageEntries(
  page: readonly DiscoveryColumnEntry[],
  checker: FindRowsChecker,
  payNetwork: string | null,
): Promise<Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>> {
  const out = new Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>();
  for (let i = 0; i < page.length; i += DISCOVERY_RESOURCES_CHECK_BATCH_SIZE) {
    const batch = page.slice(i, i + DISCOVERY_RESOURCES_CHECK_BATCH_SIZE);
    const mapped = await readChecks(() =>
      checker(
        batch.map((r) => ({
          observatoryId: r.endpointId,
          url: r.url,
          method: r.method,
          network: payNetwork ?? r.network,
        })),
        payNetwork,
      ).then((m) => {
        const slice = new Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>();
        for (const [id, c] of m) slice.set(id, { recommendation: c.recommendation });
        return slice;
      }),
    );
    for (const [id, c] of mapped) out.set(id, c);
  }
  return out;
}

function effectiveResourcesLimit(limit: number, usePrecomputedVerdicts: boolean): number {
  const cap = usePrecomputedVerdicts ? 1000 : LEGACY_MAX_RESOURCES_LIMIT;
  return Math.min(limit, cap);
}

export async function runDiscoveryResources(input: DiscoveryResourcesInput): Promise<DiscoveryResourcesResult> {
  const nowMs = input.nowMs ?? Date.now();
  const snapshot = input.loadSnapshot ? await input.loadSnapshot() : await getDeliveryFeedSnapshotCached(input.db);
  let column: DiscoveryResourcesColumn;
  try {
    column = await getDiscoveryResourcesColumnCached(snapshot, (snap) => buildDiscoveryResourcesColumn(input, snap));
  } catch (e) {
    if (e instanceof FindCheckUnreadableError) {
      return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
    }
    throw e;
  }

  const store = input.verdictsStore ?? getDiscoveryVerdictsStore();
  const storedRaw = await store.read();
  const stored = storedRaw ? parseDiscoveryVerdictsValue(storedRaw) : null;
  const usePrecomputedVerdicts = stored !== null && isFreshDiscoveryVerdicts(stored, nowMs);

  const pageLimit = effectiveResourcesLimit(input.limit, usePrecomputedVerdicts);

  if (usePrecomputedVerdicts && stored) {
    const listed = entriesAfterPrecomputedVerdicts(column.entries, stored.verdicts);
    const filtered = filteredColumnEntries(listed, input.filters);
    const total = filtered.length;
    const pageEntries = filtered.slice(input.offset, input.offset + pageLimit);
    const omitRecommendation = input.filters.network !== null;

    const tagged: { entryIndex: number; resource: DiscoveryResource }[] = [];
    for (let entryIndex = 0; entryIndex < pageEntries.length; entryIndex++) {
      const entry = pageEntries[entryIndex]!;
      const code = stored.verdicts[entry.endpointId]!;
      const vetExtras = omitRecommendation ? entry.vet402 : { ...vet402FromVerdict(code), ...entry.vet402 };
      const mapped = mapCatalogRowToDiscovery(entry.catalog, vetExtras, input.filters);
      if (mapped) tagged.push({ entryIndex, resource: mapped });
    }

    const extra = {
      ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
    };
    const provisional = { limit: pageLimit, offset: input.offset, total };
    const fittedAttempt = fitDiscoveryResourcesPage(
      tagged.map((t) => t.resource),
      provisional,
      tagged.length > 1 ? { ...extra, partialResults: true } : extra,
    );

    if (tagged.length > 0 && fittedAttempt.items.length === 0) {
      return {
        ok: false,
        status: 503,
        body: {
          error: "response_too_large",
          message: `A single listing does not fit in ${DISCOVERY_RESOURCES_MAX_BODY_BYTES} bytes.`,
        },
      };
    }

    let responseLimit = pageLimit;
    if (fittedAttempt.items.length < tagged.length) {
      responseLimit = tagged[fittedAttempt.items.length - 1]!.entryIndex + 1;
    }
    const pagination = { limit: responseLimit, offset: input.offset, total };
    const partialResults = fittedAttempt.items.length < tagged.length;
    const body = {
      x402Version: DISCOVERY_X402_VERSION,
      items: fittedAttempt.items,
      pagination,
      verdicts_as_of: stored.as_of,
      ...extra,
      ...(partialResults ? { partialResults: true } : {}),
    };
    return { ok: true, body };
  }

  const filtered = filteredColumnEntries(column.entries, input.filters);
  const total = filtered.length;
  const pageEntries = filtered.slice(input.offset, input.offset + pageLimit);

  let checks: Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>;
  try {
    const checker: FindRowsChecker = input.checkRows ?? checkFindRows;
    checks = pageEntries.length > 0 ? await checkPageEntries(pageEntries, checker, input.filters.network) : new Map();
  } catch (e) {
    if (e instanceof FindCheckUnreadableError) {
      return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
    }
    throw e;
  }

  const tagged: { entryIndex: number; resource: DiscoveryResource }[] = [];
  for (let entryIndex = 0; entryIndex < pageEntries.length; entryIndex++) {
    const entry = pageEntries[entryIndex]!;
    const check = checks.get(entry.endpointId);
    const rec = check?.recommendation ?? null;
    if (rec === "BLOCK") continue;
    const mapped = mapCatalogRowToDiscovery(
      entry.catalog,
      {
        ...(rec ? { recommendation: rec } : {}),
        ...entry.vet402,
      },
      input.filters,
    );
    if (mapped) tagged.push({ entryIndex, resource: mapped });
  }

  const extra = {
    ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
  };
  const provisional = { limit: pageLimit, offset: input.offset, total };
  const fittedAttempt = fitDiscoveryResourcesPage(
    tagged.map((t) => t.resource),
    provisional,
    tagged.length > 1 ? { ...extra, partialResults: true } : extra,
  );

  if (tagged.length > 0 && fittedAttempt.items.length === 0) {
    return {
      ok: false,
      status: 503,
      body: {
        error: "response_too_large",
        message: `A single listing does not fit in ${DISCOVERY_RESOURCES_MAX_BODY_BYTES} bytes.`,
      },
    };
  }

  let responseLimit = pageLimit;
  if (fittedAttempt.items.length < tagged.length) {
    responseLimit = tagged[fittedAttempt.items.length - 1]!.entryIndex + 1;
  }
  const pagination = { limit: responseLimit, offset: input.offset, total };
  const partialResults = fittedAttempt.items.length < tagged.length;
  const body: DiscoveryResourcesResponse & { ignored_query?: typeof input.ignored; partialResults?: boolean } = {
    x402Version: DISCOVERY_X402_VERSION,
    items: fittedAttempt.items,
    pagination,
    ...extra,
    ...(partialResults ? { partialResults: true } : {}),
  };
  return { ok: true, body };
}