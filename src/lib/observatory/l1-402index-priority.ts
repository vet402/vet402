// ============================================================
// L1 — 402 Index 経由で見つけた host の優先購入（2026-12-16）。
//
// 一度も有料購入（spent_units > 0）が無い host を、402 Index 掲載数の多い順に、
// 1 回の runL1Batch で最大 INDEX402_PRIORITY_HOSTS_PER_RUN ホストまで、各 host の
// 最安の Base USDC 出品 1 件だけ候補の先頭付近へ置く。払う経路は通常の purchaseOne のまま。
// このファイルは支払いの依存を持たない（l1-priority と同じ境界）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { BASE_USDC } from "./x402-payer";
import { INDEX402_DISCOVERY_SOURCE } from "./listing-sources";
import { censusHostSql } from "./retest-sellers-sql";

export { INDEX402_DISCOVERY_SOURCE };

/** 1 回の L1 バッチで先頭に足す host 数の上限（既定は小さく 5）。 */
export const INDEX402_PRIORITY_HOSTS_PER_RUN = 5;
/** 候補に入れてよいカタログ価格の上限（USDC 6 桁で $0.25）。 */
export const INDEX402_PRIORITY_MAX_PRICE_UNITS = 250_000n;

export const INDEX402_DISCOVERY_SELECTION = "index402_discovery" as const;

export const LOG_TAG_INDEX402_PRIORITY = "observatory.l1.index402_discovery";

export type Index402PrioritySkipReason =
  | "daily_budget_empty"
  | "no_eligible_hosts"
  | "read_failed"
  | "setup_time_budget";

export type L1Index402DiscoverySummary = {
  /** 候補に入れた件数（host ごとに 1 件）。 */
  candidates: number;
  /** 署名して支払った件数（spent_units > 0）。 */
  paid: number;
  /** 予算や枠で買わなかった件数。 */
  skipped: number;
  /** この回候補が 0 だった理由（予算・該当無し・読み取り失敗）。 */
  skipReason: Index402PrioritySkipReason | null;
  /** 署名前に飛ばした理由の内訳（既存の tier_agg と同じ作法）。 */
  skipReasons: string[];
};

/** index402TargetsSql の JS 版（DB 無し試験用）。 */
export type Index402PriorityRow = {
  id: string;
  resourceUrl: string;
  host: string;
  priceAmount: string;
  index402Listings: number;
};

export type Index402PriorityPurchase = {
  endpointId: string;
  host: string;
  spentUnits: bigint;
};

export function hostOfResourceUrl(resourceUrl: string): string {
  try {
    return new URL(resourceUrl).hostname.toLowerCase();
  } catch {
    return resourceUrl;
  }
}

export function index402ListingCountForHost(host: string, rows: readonly { host: string }[]): number {
  const h = host.toLowerCase();
  return rows.filter((r) => r.host.toLowerCase() === h).length;
}

/** 402index の snapshot 行から host ごとの掲載数（resource_key の host 部分）。 */
export function index402HostListingCounts(resourceKeys: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of resourceKeys) {
    const host = key.split("/")[0].replace(/:[0-9]+$/, "").toLowerCase();
    if (!host) continue;
    out.set(host, (out.get(host) ?? 0) + 1);
  }
  return out;
}

function priceUnits(raw: string | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  const t = raw.trim();
  const m = /^(\d{1,30})(?:\.0*)?$/.exec(t);
  if (!m) return null;
  return BigInt(m[1]);
}

/** 有料購入がまだ無い host のうち、並びと上限を満たす候補 id（多くて hostsPerRun 件）。 */
export function selectIndex402PriorityIds(input: {
  endpoints: readonly {
    id: string;
    resourceUrl: string;
    network: string | null;
    priceAmount: string | null;
    priceAsset: string | null;
    status: string;
    source: string;
  }[];
  purchases: readonly Index402PriorityPurchase[];
  index402Keys: readonly string[];
  hostsPerRun?: number;
  maxPriceUnits?: bigint;
}): string[] {
  const hostsPerRun = input.hostsPerRun ?? INDEX402_PRIORITY_HOSTS_PER_RUN;
  const maxPrice = input.maxPriceUnits ?? INDEX402_PRIORITY_MAX_PRICE_UNITS;
  const baseUsdc = BASE_USDC.toLowerCase();
  const listingCounts = index402HostListingCounts(input.index402Keys);

  const paidHosts = new Set<string>();
  for (const p of input.purchases) {
    if (p.spentUnits > 0n) paidHosts.add(p.host.toLowerCase());
  }

  type Pick = { id: string; host: string; price: bigint; listings: number };
  const cheapestPerHost = new Map<string, Pick>();

  for (const e of input.endpoints) {
    if (e.status !== "active") continue;
    const net = e.network?.toLowerCase();
    if (net !== "eip155:8453" && net !== "base") continue;
    const asset = e.priceAsset?.toLowerCase();
    if (asset !== baseUsdc) continue;
    const price = priceUnits(e.priceAmount);
    if (price === null || price <= 0n || price > maxPrice) continue;
    const host = hostOfResourceUrl(e.resourceUrl);
    if (paidHosts.has(host)) continue;
    const listings = listingCounts.get(host) ?? (e.source === INDEX402_DISCOVERY_SOURCE ? 1 : 0);
    if (listings <= 0) continue;
    const cur = cheapestPerHost.get(host);
    if (!cur || price < cur.price || (price === cur.price && e.id < cur.id)) {
      cheapestPerHost.set(host, { id: e.id, host, price, listings });
    }
  }

  return [...cheapestPerHost.values()]
    .sort((a, b) => b.listings - a.listings || Number(b.price - a.price) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, hostsPerRun)
    .map((p) => p.id);
}

function col(alias: string, name: string): SQL {
  return sql.raw(`${alias}.${name}`);
}

/** 402 Index 掲載数（active・source=402index）の副問い合わせ。 */
export function index402ListingCountSql(endpointAlias: string): SQL {
  return sql`(
    SELECT count(*)::int FROM x402_endpoints i402
    WHERE i402.source = ${INDEX402_DISCOVERY_SOURCE}
      AND i402.status = 'active'
      AND ${censusHostSql(sql`i402.resource_key`)} = ${censusHostSql(col(endpointAlias, "resource_key"))}
  )`;
}

/** host に spent_units > 0 の購入が無いこと。 */
export function index402HostUnpaidSql(endpointAlias: string): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM x402_l1_purchases ph
    JOIN x402_endpoints pe ON pe.id = ph.endpoint_id
    WHERE ${censusHostSql(sql`pe.resource_key`)} = ${censusHostSql(col(endpointAlias, "resource_key"))}
      -- blind-allow: buyer selection counts every paid row on the host, not the public reader
      AND ph.spent_units ~ '^[0-9]+$' AND ph.spent_units::numeric > 0
  )`;
}

/** Base USDC・$0.25 以下の出品条件（host の未購入・掲載数は index402EligibleHostsCte の JOIN で絞る）。 */
export function index402PriorityEndpointWhere(endpointAlias = "e"): SQL {
  return sql`
    ${col(endpointAlias, "status")} = 'active'
    AND ${col(endpointAlias, "network")} IN ('eip155:8453', 'base')
    AND lower(${col(endpointAlias, "price_asset")}) = ${BASE_USDC.toLowerCase()}
    AND ${col(endpointAlias, "price_amount")} ~ '^[0-9]{1,30}$'
    AND ${col(endpointAlias, "price_amount")}::numeric > 0
    AND ${col(endpointAlias, "price_amount")}::numeric <= ${String(INDEX402_PRIORITY_MAX_PRICE_UNITS)}
    AND ${col(endpointAlias, "pay_to")} IS NOT NULL AND ${col(endpointAlias, "pay_to")} <> ''
    AND lower(${col(endpointAlias, "resource_url")}) LIKE 'https://%'`;
}

/** Base USDC・$0.25 以下・自己出品以外の core 条件（L0 pass は呼び手が JOIN する）。副問い合わせ版（試験・後方参照用）。 */
export function index402PriorityCoreWhere(endpointAlias = "e"): SQL {
  return sql`
    ${index402PriorityEndpointWhere(endpointAlias)}
    AND ${index402HostUnpaidSql(endpointAlias)}
    AND ${index402ListingCountSql(endpointAlias)} > 0`;
}

/**
 * 402 Index host の掲載数と未購入 host を 1 回だけ数える CTE（index402TargetsSql の先頭）。
 * 行ごとの相関副問い合わせを避け、エンドポイント表の全走査を抑える。
 */
export function index402EligibleHostsCte(): SQL {
  return sql`
    index402_listing_counts AS (
      SELECT ${censusHostSql(sql`i402.resource_key`)} AS census_host,
             count(*)::int AS listings
      FROM x402_endpoints i402
      WHERE i402.source = ${INDEX402_DISCOVERY_SOURCE}
        AND i402.status = 'active'
      GROUP BY 1
    ),
    index402_paid_hosts AS (
      SELECT DISTINCT ${censusHostSql(sql`pe.resource_key`)} AS census_host
      FROM x402_l1_purchases ph
      INNER JOIN x402_endpoints pe ON pe.id = ph.endpoint_id
      -- blind-allow: buyer selection counts every paid row on the host, not the public reader
      WHERE ph.spent_units ~ '^[0-9]+$' AND ph.spent_units::numeric > 0
    ),
    index402_eligible_hosts AS (
      SELECT c.census_host, c.listings
      FROM index402_listing_counts c
      WHERE NOT EXISTS (SELECT 1 FROM index402_paid_hosts p WHERE p.census_host = c.census_host)
    )`;
}