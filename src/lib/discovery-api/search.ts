import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import { FIND_CHECK_UNREADABLE } from "@/lib/find/find-checks";
import type { getDb } from "@/lib/db/client";
import { readCatalogDiscoveryRows } from "./catalog-read";
import { mapCatalogRowToDiscovery } from "./map-resource";
import type { DiscoveryFilters } from "./query";
import { DISCOVERY_X402_VERSION, type SearchDiscoveryResourcesResponse } from "./x402-types";

export type DiscoverySearchInput = {
  query: string;
  limit: number | null;
  filters: DiscoveryFilters;
  ignored: { name: string; did_you_mean: string | null }[];
  deps: FindDeps;
  db: NonNullable<ReturnType<typeof getDb>>;
  readCatalog?: (ids: readonly string[]) => Promise<Map<string, import("./map-resource").CatalogDiscoveryRow>>;
};

export type DiscoverySearchResult =
  | { ok: true; body: SearchDiscoveryResourcesResponse & { ignored_query?: DiscoverySearchInput["ignored"] } }
  | { ok: false; status: number; body: Record<string, unknown> };

function observatoryIdFromRecordUrl(recordUrl: unknown): string | null {
  if (typeof recordUrl !== "string") return null;
  const m = /\/e\/([0-9a-f-]{36})$/i.exec(recordUrl);
  return m ? m[1]! : null;
}

export async function runDiscoverySearch(input: DiscoverySearchInput): Promise<DiscoverySearchResult> {
  const findUrl = new URL("https://vet402.com/api/v1/find");
  findUrl.searchParams.set("q", input.query);
  if (input.limit !== null) findUrl.searchParams.set("limit", String(input.limit));

  const findRes = await handleFind(new Request(findUrl), input.deps, { allowLimit: true, completeUrl: true, shortRule: true });
  const findBody = (await findRes.json()) as Record<string, unknown>;

  if (findRes.status === 503 && findBody.reason === FIND_CHECK_UNREADABLE.reason) {
    return { ok: false, status: 503, body: { ...FIND_CHECK_UNREADABLE } };
  }
  if (findRes.status !== 200) {
    return { ok: false, status: findRes.status, body: findBody };
  }

  const alternatives = Array.isArray(findBody.alternatives) ? (findBody.alternatives as Record<string, unknown>[]) : [];
  const observatoryIds = alternatives
    .map((a) => observatoryIdFromRecordUrl(a.record_url))
    .filter((id): id is string => id !== null);

  const catalog = input.readCatalog
    ? await input.readCatalog(observatoryIds)
    : await readCatalogDiscoveryRows(input.db, observatoryIds);

  const resources = [];
  for (const alt of alternatives) {
    const observatoryId = observatoryIdFromRecordUrl(alt.record_url);
    if (!observatoryId) continue;
    const row = catalog.get(observatoryId);
    if (!row) continue;
    const check = alt.check as { recommendation?: "ALLOW" | "WARN" | "BLOCK" | null } | undefined;
    const rec = check?.recommendation ?? null;
    if (rec === "BLOCK") continue;
    const recordUrl = typeof alt.record_url === "string" ? alt.record_url : undefined;
    const mapped = mapCatalogRowToDiscovery(
      row,
      {
        ...(rec ? { recommendation: rec } : {}),
        delivered_30d: typeof alt.delivered_30d === "number" ? alt.delivered_30d : undefined,
        paid_attempts_30d: typeof alt.paid_attempts_30d === "number" ? alt.paid_attempts_30d : undefined,
        last_delivered_at: typeof alt.last_delivered_at === "string" ? alt.last_delivered_at : null,
        record_url: recordUrl,
      },
      input.filters,
    );
    if (mapped) resources.push(mapped);
  }

  const body: SearchDiscoveryResourcesResponse & { ignored_query?: typeof input.ignored } = {
    x402Version: DISCOVERY_X402_VERSION,
    resources,
    pagination: { limit: resources.length, cursor: null },
    ...(input.ignored.length > 0 ? { ignored_query: input.ignored } : {}),
  };
  return { ok: true, body };
}