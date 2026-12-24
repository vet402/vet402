// ============================================================
// Seller detail for Next.js Data Cache (2 MB per entry).
// Full read stays in reader.ts; this trims payload and keeps full-host
// fields the page needs before listings are cut (headline, counts, calendar).
// ============================================================
import { paymentChainLabel } from "@/lib/observatory/chains";
import type { DeliveryCalendar } from "./delivery-calendar";
import { buildDeliveryCalendar } from "./delivery-calendar";
import {
  sellerHeadline as headlineFromListings,
  sellerLastBoughtAt,
  sellerLastBoughtHeadline,
  type SellerDetail,
  type SellerListing,
  type SellerDetailCacheView,
} from "./board";
/** Listings per page on /sellers/[host] (same as SellersViews SELLER_LISTINGS_PAGE_SIZE). */
export const SELLER_DETAIL_LISTINGS_PAGE_SIZE = 5;

/** Stay under Next.js unstable_cache entry limit (2 MB); leave margin for serialization overhead. */
export const SELLER_DETAIL_CACHE_BYTE_LIMIT = 1_900_000;

function formatCount(v: number): string {
  return v.toLocaleString("en-US");
}

/** Same text as the seller page lead (moved from SellersViews for cache precompute). */
export function otherChainSummaryLine(listings: readonly SellerListing[]): string | null {
  const counts = new Map<string, number>();
  let nListings = 0;
  for (const l of listings) {
    if (!l.otherChain) continue;
    nListings += 1;
    const chain = paymentChainLabel(l.otherChain.network);
    counts.set(chain, (counts.get(chain) ?? 0) + 1);
  }
  if (nListings === 0) return null;
  const parts = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([chain, count]) => `${chain} ${count}`);
  const word = nListings === 1 ? "listing" : "listings";
  return `Also bought on other chains: ${formatCount(nListings)} ${word} (${parts.join(", ")}). Each card lists them under Other chains.`;
}

function deliveryCalendarOf(detail: SellerDetail): DeliveryCalendar | null {
  const allRows = detail.listings.flatMap((l) => {
    const rows: { facts: import("./fix-modes").SellerRowFacts; resourceKey: string }[] = [];
    if (l.latest) rows.push({ facts: l.latest.facts, resourceKey: l.resourceKey });
    for (const e of l.earlier) rows.push({ facts: e.facts, resourceKey: l.resourceKey });
    return rows;
  });
  return buildDeliveryCalendar(allRows, detail.fetchedAt);
}

/** Page-level fields from the full read (reputation snapshot is added in cached.ts). */
export function buildSellerDetailCacheViewBase(full: SellerDetail): SellerDetailCacheView {
  return {
    listingsTotal: full.listings.length,
    headline: headlineFromListings(full),
    otherChainSummary: otherChainSummaryLine(full.listings),
    deliveryCalendar: deliveryCalendarOf(full),
    ...(() => {
      const bought = sellerLastBoughtHeadline(full);
      return { lastBoughtAt: bought.at, lastBoughtChain: bought.chain };
    })(),
  };
}

export function sellerDetailSerializedBytes(detail: SellerDetail): number {
  return Buffer.byteLength(JSON.stringify(detail), "utf8");
}

/**
 * Trim listings to fit the Data Cache byte limit; summary and sellerView stay from the full read.
 * A detail that already fits is returned as is (no cacheView), so ordinary sellers read exactly as before.
 * Linear: each listing is serialized once (JSON.stringify of an array is "[" + items joined by "," + "]").
 * If even zero listings do not fit (cacheView too large), the full detail is returned: Next then skips
 * caching it, which is the behaviour before this change.
 */
export function trimSellerDetailForDataCache(full: SellerDetail, cacheView: SellerDetailCacheView): SellerDetail {
  if (sellerDetailSerializedBytes(full) <= SELLER_DETAIL_CACHE_BYTE_LIMIT) return full;
  let used = sellerDetailSerializedBytes({ ...full, cacheView, listings: [] });
  if (used > SELLER_DETAIL_CACHE_BYTE_LIMIT) return full;
  let keep = 0;
  for (const l of full.listings) {
    const b = Buffer.byteLength(JSON.stringify(l), "utf8") + (keep > 0 ? 1 : 0);
    if (used + b > SELLER_DETAIL_CACHE_BYTE_LIMIT) break;
    used += b;
    keep += 1;
  }
  return { ...full, cacheView, listings: full.listings.slice(0, keep) };
}

/** True when listings[] holds fewer listings than the host has (trimmed for the Data Cache). */
export function sellerDetailIsTrimmed(detail: SellerDetail): boolean {
  return detail.cacheView !== undefined && detail.listings.length < detail.cacheView.listingsTotal;
}

export function sellerDetailListingsTotal(detail: SellerDetail): number {
  return detail.cacheView?.listingsTotal ?? detail.listings.length;
}
