// max_usd だけ（pay_network なし）: 掲載の price_usd と last_delivered_paid_usd で絞る。
import type { ListingDetail } from "@/lib/find/declared-schema-read";
import { listingPriceUsd } from "@/lib/find/price-usd";
import type { FindListing } from "@/lib/find/reads";
import { rankFindAlternatives, type ProtectFindRanking } from "@/lib/find/rank";
import type { JobRoles } from "@/lib/find/fit";
import { emptyLeftOut, type CallFilterActive, type LeftOutCounts } from "@/lib/find/call-filter";

const RANK_ALL = Number.MAX_SAFE_INTEGER;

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
    const pick = reasons.includes("over_max") ? "over_max" : reasons.includes("bad_amount") ? "bad_amount" : "bad_amount";
    out[pick]++;
  }
  return out;
}

export function rankListingMaxUsd(
  pool: readonly FindListing[],
  opts: {
    excludeUrl: string | null;
    job: JobRoles | null | undefined;
    protectRanking: ProtectFindRanking | null | undefined;
    cap: number;
    callFilter: CallFilterActive;
    details: ReadonlyMap<string, ListingDetail> | null;
  },
): { alternatives: FindListing[]; leftOut: LeftOutCounts; kept: number; fitCount: number } {
  const { excludeUrl, job, protectRanking, cap, callFilter, details } = opts;
  const allFit = rankFindAlternatives([...pool], excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  const fitKeys = new Set(allFit.map((s) => s.resourceKey.toLowerCase()));
  const detailOf = (id: string) => details?.get(id);
  const leftOut = countListingLeftOut(pool, fitKeys, callFilter.maxUsd, detailOf);
  const rankInput = pool.filter((s) => listingPassesMaxUsd(s, callFilter.maxUsd, detailOf(s.observatoryId)));
  const ranked =
    rankInput.length === 0
      ? []
      : rankFindAlternatives(rankInput, excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  return {
    alternatives: ranked.slice(0, Math.max(0, cap)),
    leftOut,
    kept: ranked.length,
    fitCount: allFit.length,
  };
}