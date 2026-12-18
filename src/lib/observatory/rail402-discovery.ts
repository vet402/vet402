// ============================================================
// vet402 Observatory L0 — Rail402 discovery（Stellar・2026-12-18）。
//
// 以前は件数の写しだけ（snapshot-only）だった。形は Bazaar と同じ
// （items + pagination.total）なので fetchFullCatalog / syncCatalog を使う。
//
//   GET https://mainnet.rail402.dev/discovery/resources → x402_endpoints（source = rail402_discovery）
//
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が Incentiv の後に呼ぶ。
// ============================================================
import { fetchFullCatalog, type CatalogFetchResult } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { RAIL402_DISCOVERY_SOURCE, RAIL402_DISCOVERY_URL } from "./listing-sources";

export { RAIL402_DISCOVERY_SOURCE, RAIL402_DISCOVERY_URL };

export const RAIL402_FETCH_DEADLINE_MS = 20_000;

export async function fetchRail402Discovery(
  options: { fetchImpl?: (url: string) => Promise<Response> } = {},
): Promise<CatalogFetchResult> {
  return fetchFullCatalog({
    fetchImpl: options.fetchImpl,
    baseUrl: RAIL402_DISCOVERY_URL,
    pageLimit: 100,
    sleepMs: 150,
    maxRetriesPerPage: 3,
    deadlineMs: RAIL402_FETCH_DEADLINE_MS,
  });
}

export async function syncRail402Discovery(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary> {
  const fetchResult = options.fetchResult ?? (await fetchRail402Discovery());
  return syncCatalog({ fetchResult, today: options.today, source: RAIL402_DISCOVERY_SOURCE });
}