// Data Cache payload for large seller hosts (2026-11-29).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSellerDetail, sellerHeadline } from "@/lib/sellers/board";
import {
  SELLER_DETAIL_CACHE_BYTE_LIMIT,
  buildSellerDetailCacheViewBase,
  sellerDetailSerializedBytes,
  trimSellerDetailForDataCache,
} from "@/lib/sellers/detail-cache";
import { buildSellerDetailCacheViewWithReputation } from "@/lib/sellers/seller-detail-cache-view";
import {
  SELLER_DETAIL_LISTINGS_PAGE_SIZE,
  sellerDetailIsTrimmed,
  sellerDetailListingsTotal,
} from "@/lib/sellers/detail-cache";
import {
  deliveredListings,
  latestDeliveredRecordId,
  reputationDetailEligible,
  reputationHostEvidence,
  reputationPageEligible,
} from "@/lib/sellers/reputation";
import { sellerListingsOnPage } from "@/components/site/sellers/SellersViews";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";

const FETCHED = "2026-11-29T08:00:00.000Z";

function bigSellerDetail(n: number) {
  const endpoints = Array.from({ length: n }, (_, i) => ({
    endpointId: `e-${i}`,
    resourceKey: `big.example/r${i}`,
    resourceUrl: `https://big.example/r${i}`,
    method: "GET",
    priceAmount: "1000",
  }));
  return buildSellerDetail("big.example", endpoints, [], FETCHED);
}

test("trimmed large seller detail stays under cache byte limit", () => {
  const full = bigSellerDetail(8800);
  assert.ok(sellerDetailSerializedBytes(full) > SELLER_DETAIL_CACHE_BYTE_LIMIT);
  const view = buildSellerDetailCacheViewWithReputation(full);
  const trimmed = trimSellerDetailForDataCache(full, view);
  assert.ok(trimmed.listings.length < full.listings.length);
  assert.equal(trimmed.summary.listings, full.summary.listings);
  assert.equal(trimmed.sellerView, full.sellerView);
  assert.ok(sellerDetailSerializedBytes(trimmed) <= SELLER_DETAIL_CACHE_BYTE_LIMIT);
  assert.equal(trimmed.cacheView?.listingsTotal, full.summary.listings);
});

test("small seller detail is returned as is (no cacheView, same object)", () => {
  const full = buildSellerDetail(
    "shop.example",
    [{ endpointId: "e1", resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", method: "GET", priceAmount: "1" }],
    [],
    FETCHED,
  );
  const trimmed = trimSellerDetailForDataCache(full, buildSellerDetailCacheViewWithReputation(full));
  assert.equal(trimmed, full);
  assert.equal(trimmed.cacheView, undefined);
  assert.equal(sellerDetailIsTrimmed(trimmed), false);
});

test("cache byte limit is below the Next.js Data Cache entry limit (2 MiB)", () => {
  assert.ok(SELLER_DETAIL_CACHE_BYTE_LIMIT < 2 * 1024 * 1024);
});

test("88,000-listing seller (production scale) trims under the limit in linear time", () => {
  const full = bigSellerDetail(88_000);
  assert.ok(sellerDetailSerializedBytes(full) > 10 * SELLER_DETAIL_CACHE_BYTE_LIMIT);
  const t0 = Date.now();
  const trimmed = trimSellerDetailForDataCache(full, buildSellerDetailCacheViewWithReputation(full));
  const ms = Date.now() - t0;
  assert.ok(ms < 10_000, `trim took ${ms} ms`);
  const bytes = sellerDetailSerializedBytes(trimmed);
  assert.ok(bytes <= SELLER_DETAIL_CACHE_BYTE_LIMIT, `${bytes} bytes`);
  assert.ok(trimmed.listings.length >= SELLER_DETAIL_LISTINGS_PAGE_SIZE, "page 1 still comes from the cache");
  // the fitted prefix is maximal: one more listing would cross the limit
  const plusOne = { ...trimmed, listings: full.listings.slice(0, trimmed.listings.length + 1) };
  assert.ok(sellerDetailSerializedBytes(plusOne) > SELLER_DETAIL_CACHE_BYTE_LIMIT);
  assert.deepEqual(trimmed.listings, full.listings.slice(0, trimmed.listings.length));
  assert.equal(sellerDetailListingsTotal(trimmed), 88_000);
  assert.equal(sellerListingsOnPage(trimmed, 9999).totalPages, sellerListingsOnPage(full, 9999).totalPages);
  assert.equal(trimmed.hasConfirmedSeller, full.hasConfirmedSeller);
  assert.deepEqual(trimmed.selectedBy, full.selectedBy);
});

const deliveredRow: SellerRowFacts = {
  endpointId: "e-0",
  status: "settled",
  httpStatusPaid: 200,
  txHash: "0x" + "aa".repeat(32),
  attemptedAt: "2026-11-20T12:00:00Z",
  network: "eip155:8453",
  method: "GET",
  meta: null,
  schema: null,
  unpaidStatus: null,
  selection: null,
  verifyReason: null,
};

test("trimmed detail keeps reputation and headline judgements of the full read", () => {
  const n = 9000;
  const endpoints = Array.from({ length: n }, (_, i) => ({
    endpointId: `e-${i}`,
    resourceKey: `rep.example/r${i}`,
    resourceUrl: `https://rep.example/r${i}`,
    method: "GET",
    priceAmount: "1000",
  }));
  const rows = [deliveredRow, { ...deliveredRow, endpointId: "e-7", attemptedAt: "2026-11-21T12:00:00Z" }];
  const full = buildSellerDetail("rep.example", endpoints, rows, FETCHED);
  const trimmed = JSON.parse(
    JSON.stringify(trimSellerDetailForDataCache(full, buildSellerDetailCacheViewWithReputation(full))),
  ) as typeof full;
  assert.ok(sellerDetailIsTrimmed(trimmed));
  assert.deepEqual(sellerHeadline(trimmed), sellerHeadline(full));
  assert.equal(reputationDetailEligible(trimmed), reputationDetailEligible(full));
  assert.equal(reputationPageEligible(trimmed), reputationPageEligible(full));
  assert.deepEqual(reputationHostEvidence(trimmed), reputationHostEvidence(full));
  assert.deepEqual(deliveredListings(trimmed), deliveredListings(full));
  assert.equal(latestDeliveredRecordId(trimmed), latestDeliveredRecordId(full));
  assert.deepEqual(trimmed.sellerView, full.sellerView);
  assert.deepEqual(trimmed.summary, full.summary);
});

test("JSON round-trip keeps cacheView and summary", () => {
  const full = bigSellerDetail(9000);
  const view = buildSellerDetailCacheViewWithReputation(full);
  const trimmed = trimSellerDetailForDataCache(full, view);
  const thawed = JSON.parse(JSON.stringify(trimmed)) as typeof trimmed;
  assert.equal(thawed.summary.listings, full.summary.listings);
  assert.equal(thawed.cacheView?.listingsTotal, full.summary.listings);
  assert.deepEqual(thawed.sellerView, full.sellerView);
  assert.equal(sellerDetailSerializedBytes(thawed), sellerDetailSerializedBytes(trimmed));
});

test("cacheView headline matches full listing scan", () => {
  const full = buildSellerDetail(
    "mix.example",
    [
      { endpointId: "e1", resourceKey: "mix.example/a", resourceUrl: "https://mix.example/a", method: "GET", priceAmount: "1" },
    ],
    [],
    FETCHED,
    undefined,
    [
      {
        endpointId: "e1",
        network: "stellar:pubnet",
        status: "settled",
        attemptedAt: "2026-11-20T12:00:00Z",
        httpStatusPaid: 200,
      },
    ],
  );
  const view = buildSellerDetailCacheViewBase(full);
  assert.deepEqual(view.headline, sellerHeadline(full));
  assert.ok(view.otherChainSummary?.includes("Stellar"));
});
