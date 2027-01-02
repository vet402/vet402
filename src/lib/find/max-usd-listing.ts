// max_usd だけ（pay_network なし）: 掲載の price_usd と last_delivered_paid_usd で絞る。
import type { ListingDetail } from "@/lib/find/declared-schema-read";
import { listingPriceUsd } from "@/lib/find/price-usd";
import type { FindListing } from "@/lib/find/reads";
import { rankFindAlternatives, type ProtectFindRanking } from "@/lib/find/rank";
import type { JobRoles } from "@/lib/find/fit";
import { emptyLeftOut, type CallFilterActive, type LeftOutCounts } from "@/lib/find/call-filter";

const RANK_ALL = Number.MAX_SAFE_INTEGER;

/** 最後の払いの額が読めなかった時だけ答えに付ける。掲載の額だけで絞ったことを黙らない。 */
export const MAX_USD_LISTED_ONLY_NOTE = "The amounts of past purchases could not be read, so max_usd was compared with the listed price alone.";
export const maxUsdNote = (details: ReadonlyMap<string, ListingDetail> | null): { max_usd_note?: string } => (details === null ? { max_usd_note: MAX_USD_LISTED_ONLY_NOTE } : {});

/** 未購入の掲載は、掲載の額だけで比べる。読めない額は残さない。 */
export const untestedWithinMaxUsd = (s: { priceAmount: string | null; priceAsset?: string | null; network: string | null }, maxUsd: string): boolean => {
  const price = listingPriceUsd(s.priceAmount, s.priceAsset, s.network);
  return price !== null && price <= Number(maxUsd);
};

export type ListingMaxUsdReason = "keep" | "bad_amount" | "over_max";

export function listingMaxUsdReason(
  listing: FindListing,
  maxUsd: string,
  lastDeliveredPaidUsd: number | undefined,
): ListingMaxUsdReason {
  const cap = Number(maxUsd);
  const price = listingPriceUsd(listing.priceAmount, listing.priceAsset, listing.network);
  if (price === null) return "bad_amount";
  if (price > cap) return "over_max";
  if (typeof lastDeliveredPaidUsd === "number" && lastDeliveredPaidUsd > cap) return "over_max";
  return "keep";
}

export function listingPassesMaxUsd(
  listing: FindListing,
  maxUsd: string,
  detail: ListingDetail | undefined,
): boolean {
  return listingMaxUsdReason(listing, maxUsd, detail?.lastDeliveredPaidUsd) === "keep";
}

function countListingLeftOut(
  pool: readonly FindListing[],
  fitKeys: ReadonlySet<string>,
  maxUsd: string,
  detailFor: (id: string) => ListingDetail | undefined,
): LeftOutCounts {
  const out = emptyLeftOut();
  const byKey = new Map<string, FindListing[]>();
  for (const row of pool) {
    const key = row.resourceKey.toLowerCase();
    if (!fitKeys.has(key)) continue;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  for (const rows of byKey.values()) {
    const reasons = rows.map((r) => listingMaxUsdReason(r, maxUsd, detailFor(r.observatoryId)?.lastDeliveredPaidUsd));
    if (reasons.some((r) => r === "keep")) continue;
    out[reasons.includes("over_max") ? "over_max" : "bad_amount"]++;
  }
  return out;
}

type ListingMaxUsdOpts = {
  excludeUrl: string | null;
  job: JobRoles | null | undefined;
  protectRanking: ProtectFindRanking | null | undefined;
  cap: number;
  callFilter: CallFilterActive;
};

/** 払った額が要るのは、用途に合い、掲載の額が上限以下の掲載だけ。それ以外は読む前に外れると決まる。 */
export function idsNeedingPaidUsd(pool: readonly FindListing[], opts: ListingMaxUsdOpts): string[] {
  const fitKeys = fitKeysOf(pool, opts);
  return [...new Set(pool.filter((s) => fitKeys.has(s.resourceKey.toLowerCase()) && listingMaxUsdReason(s, opts.callFilter.maxUsd, undefined) === "keep").map((s) => s.observatoryId))];
}

const fitKeysOf = (pool: readonly FindListing[], o: ListingMaxUsdOpts): Set<string> =>
  new Set(rankFindAlternatives([...pool], o.excludeUrl, RANK_ALL, o.job, o.protectRanking).alternatives.map((s) => s.resourceKey.toLowerCase()));

export function rankListingMaxUsd(
  pool: readonly FindListing[],
  opts: ListingMaxUsdOpts & { details: ReadonlyMap<string, ListingDetail> | null },
): { alternatives: FindListing[]; leftOut: LeftOutCounts; kept: number; fitCount: number } {
  const { excludeUrl, job, protectRanking, cap, callFilter, details } = opts;
  const fitKeys = fitKeysOf(pool, opts);
  const detailOf = (id: string) => details?.get(id);
  const within = pool.filter((s) => listingPassesMaxUsd(s, callFilter.maxUsd, detailOf(s.observatoryId)));
  const ranked = within.length === 0 ? [] : rankFindAlternatives(within, excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  return {
    alternatives: ranked.slice(0, Math.max(0, cap)),
    leftOut: countListingLeftOut(pool, fitKeys, callFilter.maxUsd, detailOf),
    kept: ranked.length,
    fitCount: fitKeys.size,
  };
}
