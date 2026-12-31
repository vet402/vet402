import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import { FIND_CHECK_UNREADABLE } from "@/lib/find/find-checks";
import { withNetworkAlias } from "@/lib/find/network-alias";
import type { getDb } from "@/lib/db/client";
import { EXTERNAL_CATALOG_PAGE_MAX_BYTES, readExternalJson } from "@/lib/net/read-external-response";
import {
  readLastDeliveredL2SchemaForEndpoints,
  type LastDeliveredL2Schema,
} from "@/lib/delivery/last-delivered-l2-schema";
import { readCatalogDiscoveryRows } from "./catalog-read";
import { mapCatalogRowToDiscovery, searchPostFilters } from "./map-resource";
import { SEARCH_ALLOWED, type DiscoveryFilters } from "./query";
import { DISCOVERY_X402_VERSION, type SearchDiscoveryResourcesResponse } from "./x402-types";

export type DiscoverySearchInput = {
  query: string;
  query_used: string | null;
  limit: number;
  limit_clamped: boolean;
  query_trimmed: boolean;
  filters: DiscoveryFilters;
  ignored: { name: string; did_you_mean: string | null }[];
  deps: FindDeps;
  db: NonNullable<ReturnType<typeof getDb>>;
  readCatalog?: (ids: readonly string[]) => Promise<Map<string, import("./map-resource").CatalogDiscoveryRow>>;
  readLastDeliveredL2?: (
    wanted: readonly { endpointId: string; lastDeliveredAt: string }[],
  ) => Promise<Map<string, LastDeliveredL2Schema>>;
};

export type DiscoverySearchResult =
  | {
      ok: true;
      body: SearchDiscoveryResourcesResponse & {
        ignored_query?: DiscoverySearchInput["ignored"];
        query_used?: string;
      };
    }
  | { ok: false; status: number; body: Record<string, unknown> };

export function observatoryIdFromRecordUrl(recordUrl: unknown): string | null {
  if (typeof recordUrl !== "string") return null;
  const m = /\/e\/([0-9a-f-]{36})$/i.exec(recordUrl);
  return m ? m[1]! : null;
}

/** Test and docs: URL handed to handleFind for a discovery search request. */
export function discoveryFindRequestUrl(input: Pick<DiscoverySearchInput, "query" | "limit" | "filters">): string | { conflict: string } {
  const u = buildFindUrl({
    ...input,
    query_used: null,
    limit_clamped: false,
    query_trimmed: false,
    ignored: [],
    deps: { findAlternatives: async () => ({ fetchedAt: "", listings: [] }), checkRows: async () => new Map(), db: null },
    db: {} as never,
  });
  if ("conflict" in u) return u;
  return u.href;
}

function buildFindUrl(input: DiscoverySearchInput): URL | { conflict: string } {
  const sent = new URLSearchParams();
  sent.set("q", input.query);
  sent.set("limit", String(input.limit));
  if (input.filters.network) sent.set("network", input.filters.network);
  const alias = withNetworkAlias(sent);
  if ("conflict" in alias) return { conflict: alias.conflict };
  return new URL(`https://vet402.com/api/v1/find?${alias.params.toString()}`);
}

export async function runDiscoverySearch(input: DiscoverySearchInput): Promise<DiscoverySearchResult> {
  const findUrl = buildFindUrl(input);
  if ("conflict" in findUrl) {
    return {
      ok: false,
      status: 400,
      body: { error: "invalid_query", message: findUrl.conflict, allowed: [...SEARCH_ALLOWED] },
    };
  }

  const findRes = await handleFind(new Request(findUrl), input.deps, { allowLimit: true, completeUrl: true, shortRule: true });
  const findRead = await readExternalJson(findRes, EXTERNAL_CATALOG_PAGE_MAX_BYTES);
  if (!findRead.ok) return { ok: false, status: 503, body: { error: "temporarily_unavailable" } };
  const findBody = findRead.value as Record<string, unknown>;

  if (findRes.status === 503 && findBody.reason === FIND_CHECK_UNREADABLE.reason) {
    return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
  }
  if (findRes.status !== 200) {
    return { ok: false, status: findRes.status, body: findBody };
  }

  return finishDiscoverySearchFromFindBody(input, findBody);
}

/** Maps a successful find JSON body to discovery search (used by tests with synthetic alternatives). */
export async function finishDiscoverySearchFromFindBody(
  input: DiscoverySearchInput,
  findBody: Record<string, unknown>,
): Promise<DiscoverySearchResult> {
  const alternatives = Array.isArray(findBody.alternatives) ? (findBody.alternatives as Record<string, unknown>[]) : [];
  const observatoryIds = alternatives
    .map((a) => observatoryIdFromRecordUrl(a.record_url))
    .filter((id): id is string => id !== null);

  const catalog = input.readCatalog
    ? await input.readCatalog(observatoryIds)
    : await readCatalogDiscoveryRows(input.db, observatoryIds);

  const wantedL2 = alternatives.flatMap((alt) => {
    const observatoryId = observatoryIdFromRecordUrl(alt.record_url);
    const lastDeliveredAt = typeof alt.last_delivered_at === "string" ? alt.last_delivered_at : null;
    if (!observatoryId || lastDeliveredAt === null) return [];
    return [{ endpointId: observatoryId, lastDeliveredAt }];
  });
  const l2ByEndpoint = input.readLastDeliveredL2
    ? await input.readLastDeliveredL2(wantedL2)
    : await readLastDeliveredL2SchemaForEndpoints(input.db, wantedL2);

  const postFilters = searchPostFilters(input.filters);
  const resources = [];
  let postFilterCandidates = 0;
  let omitted = 0;
  for (const alt of alternatives) {
    const observatoryId = observatoryIdFromRecordUrl(alt.record_url);
    if (!observatoryId) {
      omitted += 1;
      continue;
    }
    const row = catalog.get(observatoryId);
    if (!row) {
      omitted += 1;
      continue;
    }
    const check = alt.check as { recommendation?: "ALLOW" | "WARN" | "BLOCK" | null } | undefined;
    const rec = check?.recommendation ?? null;
    if (rec === "BLOCK") continue;
    postFilterCandidates += 1;
    const recordUrl = typeof alt.record_url === "string" ? alt.record_url : undefined;
    const mapped = mapCatalogRowToDiscovery(
      row,
      {
        ...(rec ? { recommendation: rec } : {}),
        delivered_30d: typeof alt.delivered_30d === "number" ? alt.delivered_30d : undefined,
        paid_attempts_30d: typeof alt.paid_attempts_30d === "number" ? alt.paid_attempts_30d : undefined,
        last_delivered_at: typeof alt.last_delivered_at === "string" ? alt.last_delivered_at : null,
        last_delivered_l2_schema: observatoryId ? (l2ByEndpoint.get(observatoryId) ?? null) : null,
        record_url: recordUrl,
      },
      postFilters,
    );
    if (mapped) resources.push(mapped);
  }

  const filteredPartial = omitted > 0 || resources.length < postFilterCandidates;
  const partialResults = input.limit_clamped || input.query_trimmed || filteredPartial;

  const body: SearchDiscoveryResourcesResponse & { ignored_query?: typeof input.ignored; query_used?: string } = {
    x402Version: DISCOVERY_X402_VERSION,
    resources,
    pagination: { limit: input.limit, cursor: null },
    ...(partialResults ? { partialResults: true } : {}),
    ...(input.query_used ? { query_used: input.query_used } : {}),
    ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
  };
  return { ok: true, body };
}
