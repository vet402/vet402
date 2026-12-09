// ============================================================
// vet402 Observatory L0 — Celo x402 facilitator discovery（2026-12-09）。
//
// Celo facilitator は mainnet の /discovery/resources を公開する。形（items + pagination.total・
// extensions.bazaar）は CDP Bazaar と同じなので fetchFullCatalog / parseCatalogItem をそのまま使う。
// 2026-12-09 実測: 本番 5 件（api.chainmarket-api.workers.dev 2 件・gateway.usebuy.ai 3 件、
// eip155:42220、USDC と USDT 系）。testnet は取り込まない。
//
//   本番  https://api.x402.celo.org/discovery/resources → x402_endpoints（source = celo_discovery）
//
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が Blocky402 の後に呼ぶ。締切は 20 秒。
// 途中で止まっても読めたページは upsert し、complete=false のあいだ delist は出さない（CDP と同じ規則）。
// ============================================================
import { fetchFullCatalog, type CatalogFetchResult } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { CELO_DISCOVERY_SOURCE, CELO_DISCOVERY_URL } from "./listing-sources";

export { CELO_DISCOVERY_SOURCE, CELO_DISCOVERY_URL };

export const CELO_FETCH_DEADLINE_MS = 20_000;

export async function fetchCeloDiscovery(
  options: {
    fetchImpl?: (url: string) => Promise<Response>;
    baseUrl?: string;
    sleepMs?: number;
    maxRetriesPerPage?: number;
    deadlineMs?: number;
  } = {},
): Promise<CatalogFetchResult> {
  return fetchFullCatalog({
    fetchImpl: options.fetchImpl,
    baseUrl: options.baseUrl ?? CELO_DISCOVERY_URL,
    pageLimit: 100,
    sleepMs: options.sleepMs ?? 150,
    maxRetriesPerPage: options.maxRetriesPerPage ?? 3,
    deadlineMs: options.deadlineMs ?? CELO_FETCH_DEADLINE_MS,
  });
}

/** 本番配線: Celo facilitator の目録 → x402_endpoints（source = celo_discovery）。 */
export async function syncCeloDiscovery(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary> {
  const fetchResult = options.fetchResult ?? (await fetchCeloDiscovery());
  return syncCatalog({ fetchResult, today: options.today, source: CELO_DISCOVERY_SOURCE });
}