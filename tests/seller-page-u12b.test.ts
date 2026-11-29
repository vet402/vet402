// U12b (2026-11-29): seller host page horizontal scroll and listings pagination.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SellerDeliveryCalendar from "@/components/site/sellers/SellerDeliveryCalendar";
import { SellerDetailView, sellerListingsOnPage, SELLER_LISTINGS_PAGE_SIZE } from "@/components/site/sellers/SellersViews";
import { buildSellerDetail } from "@/lib/sellers/board";
import { SELLER_DETAIL_LISTINGS_PAGE_SIZE } from "@/lib/sellers/detail-cache";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";

const FETCHED = "2026-11-29T08:00:00.000Z";

function read(path: string) {
  return readFileSync(path, "utf8");
}

test("seller page fact tables use TableScroll (not page-level overflow only)", () => {
  const cal = read("src/components/site/sellers/SellerDeliveryCalendar.tsx");
  assert.match(cal, /TableScroll/);
  assert.doesNotMatch(cal, /overflow-x-auto/);
  assert.match(read("src/components/site/sellers/SellersViews.tsx"), /TableScroll[\s\S]*fact-table/);
});

test("delivery calendar renders fact-table inside table-scroll region", () => {
  const endpoints = [
    { endpointId: "e1", resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", method: "GET", priceAmount: "1" },
  ];
  const row: SellerRowFacts = {
    endpointId: "e1",
    status: "settled",
    httpStatusPaid: 200,
    txHash: `0x${"aa".repeat(32)}`,
    attemptedAt: "2026-11-28T12:00:00Z",
    network: "eip155:8453",
    method: "GET",
    meta: null,
    schema: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
  };
  const detail = buildSellerDetail("shop.example", endpoints, [row], FETCHED);
  const html = renderToStaticMarkup(createElement(SellerDeliveryCalendar, { detail }));
  assert.match(html, /role="region"[^>]*table-scroll|table-scroll[^>]*role="region"/);
  assert.match(html, /<table class="fact-table/);
  assert.match(html, /Purchases by listing and day/);
});

test("listings per page is five and sellerListingsOnPage slices", () => {
  assert.equal(SELLER_DETAIL_LISTINGS_PAGE_SIZE, 5);
  assert.equal(SELLER_LISTINGS_PAGE_SIZE, SELLER_DETAIL_LISTINGS_PAGE_SIZE);
  const n = 12;
  const endpoints = Array.from({ length: n }, (_, i) => ({
    endpointId: `e-${i}`,
    resourceKey: `big.example/r${i}`,
    resourceUrl: `https://big.example/r${i}`,
    method: "GET",
    priceAmount: "1",
  }));
  const detail = buildSellerDetail("big.example", endpoints, [], FETCHED);
  const page1 = sellerListingsOnPage(detail, 1);
  assert.equal(page1.listings.length, 5);
  assert.equal(page1.totalPages, 3);
  const html = renderToStaticMarkup(
    createElement(SellerDetailView, {
      detail,
      page: 1,
      now: Date.parse(FETCHED),
      revalidateSec: 900,
    }),
  );
  const cards = html.match(/id="listing-e-/g) ?? [];
  assert.equal(cards.length, 5);
  assert.match(html, /Page 1 of 3/);
  assert.match(html, /\?page=2/);
});