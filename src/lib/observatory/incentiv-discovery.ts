// ============================================================
// vet402 Observatory L0 — Incentiv facilitator discovery（2026-12-18）。
//
// Incentiv は eip155:24101 向けの x402 v2 facilitator。
// GET https://x402.incentiv.io/discovery/resources は Bazaar 形（items + pagination）。
// 公開 API 文書（MIT）に discovery の GET があり、レート制限はあるが読み取り専用。
//
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が 402 Index の後に呼ぶ。
// ============================================================
import { fetchFullCatalog, type CatalogFetchResult } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { INCENTIV_DISCOVERY_SOURCE, INCENTIV_DISCOVERY_URL } from "./listing-sources";

export { INCENTIV_DISCOVERY_SOURCE, INCENTIV_DISCOVERY_URL };

/** API 文書: limit は最大 100。 */
export const INCENTIV_DISCOVERY_PAGE_LIMIT = 100;
export const INCENTIV_FETCH_DEADLINE_MS = 25_000;

export function incentivPageLimit(requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested) || requested < 1) return INCENTIV_DISCOVERY_PAGE_LIMIT;
  return Math.min(Math.floor(requested), INCENTIV_DISCOVERY_PAGE_LIMIT);
}

export async function fetchIncentivDiscovery(
  options: {
    fetchImpl?: (url: string) => Promise<Response>;
    pageLimit?: number;
    deadlineMs?: number;
  } = {},
): Promise<CatalogFetchResult> {
  return fetchFullCatalog({
    fetchImpl: options.fetchImpl,
    baseUrl: INCENTIV_DISCOVERY_URL,
    pageLimit: incentivPageLimit(options.pageLimit),
    sleepMs: 150,
    maxRetriesPerPage: 3,
    deadlineMs: options.deadlineMs ?? INCENTIV_FETCH_DEADLINE_MS,
  });
}

export async function syncIncentivDiscovery(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary> {
  const fetchResult = options.fetchResult ?? (await fetchIncentivDiscovery());
  return syncCatalog({ fetchResult, today: options.today, source: INCENTIV_DISCOVERY_SOURCE });
}