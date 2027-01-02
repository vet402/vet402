// ============================================================
// MCP の route が使う読み手（2026-10-28）。
//
// ① は decide の既存の 5 分の LRU（src/lib/decision/cache.ts）のまま。
// ③ は /sellers/[host] と同じ cached の読み手（unstable_cache・PUBLIC_READ_REVALIDATE = 300 秒）と、
//   ホストの出品・購入を同じ窓でキャッシュした読み手。返す as_of は DB を読んだ時刻（fetchedAt）。
// unstable_cache は tsx のテストの中で動かないので、pg テストは reads.ts と sellers/reader.ts を直接渡す。
// ============================================================
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { decide } from "@/lib/decision/decide";
import { alternateEndpointRowsForResourceId, getEndpointWithNetwork, resolve, resolveForRoute } from "@/lib/resolve/lookup";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import {
  getPurchasedHostsCached,
  getSellerBoardCached,
  getSellerDetailCached,
  getSellerLostSalesCached,
  getSellerOtherChainsCached,
} from "@/lib/sellers/cached";
import { getVerdictAlternativesIndexCached } from "@/lib/alternatives/cache";
import { productionAlternativeGate } from "@/lib/alternatives/confirm";
import { sellerDetailIsTrimmed } from "@/lib/sellers/detail-cache";
import { readSellerDetail } from "@/lib/sellers/reader";
import type { SellerDetail } from "@/lib/sellers/board";
import { checkFindRows } from "@/lib/find/find-checks";
import { readListingDetails } from "@/lib/find/declared-schema-read";
import { readFindAlternatives } from "@/lib/find/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { readFindUntested, readHostExtras, readL1Purchases, type HostExtras } from "./reads";
import type { McpDeps } from "./tools";

const FIND_MIN_DELIVERED_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

class McpDbUnavailable extends Error {}

/**
 * check_endpoint counts every listing (paid, delivered, L0) and lists them all. A detail trimmed for the
 * Data Cache (very large hosts, 2026-11-29) holds only the first listings, so read the full host instead.
 * Ordinary hosts are never trimmed and keep the cached read.
 */
async function sellerDetailForMcp(host: string): Promise<SellerDetail | null> {
  const cached = await getSellerDetailCached(host);
  if (!cached || !sellerDetailIsTrimmed(cached)) return cached;
  return readSellerDetail(db(), host);
}

function db() {
  const d = getDb();
  if (!d) throw new McpDbUnavailable("database not configured");
  return d;
}

const getHostExtrasCached: (host: string) => Promise<HostExtras> = unstable_cache(
  async (host: string) => readHostExtras(db(), host),
  ["mcp:host-extras:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

export function productionMcpDeps(): McpDeps {
  return {
    // DB が無いときに「カタログに無い」と答えない（resolve は DB が無いと空を返す）。読めないなら 503 にする。
    resolve: (q, opts) => {
      db();
      return resolve(q, opts);
    },
    resolveForRoute: (q, opts) => {
      db();
      return resolveForRoute(q, opts);
    },
    decide,
    // DB が無いときに「その id の出品は無い」（endpoint_mismatch）や「他の出品は無い」と答えない。読めないなら 503 にする。
    endpointById: (id) => {
      db();
      return getEndpointWithNetwork(id);
    },
    sameResourceListings: (resourceIdHex, primaryObservatoryId) => {
      db();
      return alternateEndpointRowsForResourceId(resourceIdHex, primaryObservatoryId);
    },
    listingDetails: (ids, windowDays = FIND_WINDOW_DAYS) => readListingDetails(db(), ids, windowDays, true),
    l1Purchases: (id) => readL1Purchases(db(), id),
    sellerPage: {
      board: getSellerBoardCached,
      detail: sellerDetailForMcp,
      purchasedHosts: getPurchasedHostsCached,
      otherChains: getSellerOtherChainsCached,
    },
    hostExtras: getHostExtrasCached,
    lostSales: getSellerLostSalesCached,
    findAlternatives: (like, poolLimit, ctx) =>
      readFindAlternatives(db(), like, {
        limit: poolLimit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
    checkFindRows: (rows, payNetwork) => {
      db();
      return checkFindRows(rows, payNetwork);
    },
    findUntested: (like, ctx) => readFindUntested(db(), like, ctx),
    verdictAlternativesIndex: () => getVerdictAlternativesIndexCached(db()),
    verdictAlternativesGate: productionAlternativeGate,
  };
}

/** テスト用の差し替え口（pg テストが reader を直接渡す）。null で本番の読み手に戻る。 */
let override: McpDeps | null = null;
export function setMcpDepsForTest(deps: McpDeps | null): void {
  override = deps;
}

/** route が要求ごとに読む。 */
export function mcpDeps(): McpDeps {
  return override ?? productionMcpDeps();
}
