// ============================================================
// vet402 Observatory L0 — Rail402 discovery（Stellar・2026-12-18）。
//
// 形は Bazaar と同じ（items + pagination.total）なので fetchFullCatalog / syncCatalog を使う。
// mainnet.rail402.dev の目録のうち、試験網の network（stellar:testnet など）は Blocky402 の試験網と同様
// x402_endpoints に入れず、件数の写しだけ（source = rail402_testnet_discovery）に残す。
//
//   GET https://mainnet.rail402.dev/discovery/resources
//     → stellar:pubnet 等 → x402_endpoints（source = rail402_discovery）
//     → 試験網の行 → x402_catalog_snapshots のみ
//
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が Incentiv の後に呼ぶ。
// ============================================================
import { getDb } from "@/lib/db/client";
import { isTestnet } from "./chains";
import { fetchFullCatalog, type CatalogFetchResult, type ParsedCatalogItem } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import {
  RAIL402_DISCOVERY_SOURCE,
  RAIL402_DISCOVERY_URL,
  RAIL402_TESTNET_DISCOVERY_SOURCE,
} from "./listing-sources";
import { recordSnapshotOnlyCatalog } from "./snapshot-only-catalogs";

export { RAIL402_DISCOVERY_SOURCE, RAIL402_DISCOVERY_URL, RAIL402_TESTNET_DISCOVERY_SOURCE };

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

/** 公開の母集団（x402_endpoints）から外す試験網の network。isTestnet に無い id もここで拾う。 */
export function rail402NetworkExcludedFromMeasuredPopulation(network: string | null | undefined): boolean {
  if (!network) return false;
  if (isTestnet(network)) return true;
  const n = network.toLowerCase();
  return n === "stellar:testnet" || n === "hedera:testnet";
}

export function splitRail402CatalogItems(items: readonly ParsedCatalogItem[]): {
  measured: ParsedCatalogItem[];
  testnet: ParsedCatalogItem[];
} {
  const measured: ParsedCatalogItem[] = [];
  const testnet: ParsedCatalogItem[] = [];
  for (const item of items) {
    if (rail402NetworkExcludedFromMeasuredPopulation(item.network)) testnet.push(item);
    else measured.push(item);
  }
  return { measured, testnet };
}

export async function syncRail402Discovery(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary & { testnetSnapshotCount: number }> {
  const fetchResult = options.fetchResult ?? (await fetchRail402Discovery());
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const { measured, testnet } = splitRail402CatalogItems(fetchResult.items);
  const measuredFetch: CatalogFetchResult = {
    ...fetchResult,
    items: measured,
    totalCount: fetchResult.totalCount,
    fetchedCount: measured.length,
  };
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const testnetResult: CatalogFetchResult = {
    items: testnet,
    totalCount: testnet.length,
    fetchedCount: testnet.length,
    complete: fetchResult.complete,
  };
  await recordSnapshotOnlyCatalog(db, RAIL402_TESTNET_DISCOVERY_SOURCE, testnetResult, today);
  const summary = await syncCatalog({ fetchResult: measuredFetch, today, source: RAIL402_DISCOVERY_SOURCE });
  return { ...summary, testnetSnapshotCount: testnet.length };
}