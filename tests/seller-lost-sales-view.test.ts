// /sellers/<host> の両頁（Base と他チェーン）に、直近30日の節が出る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SellerLostSalesSection, LOST_SALES_HEADING } from "@/components/site/sellers/SellerLostSalesSection";
import { SellerDetailView, SellerOtherChainsView } from "@/components/site/sellers/SellersViews";
import { buildSellerDetail, buildSellerOtherChains } from "@/lib/sellers/board";
import { LOST_SALE_FIX, summarizeLostSales, type LostSaleEvidence } from "@/lib/sellers/lost-sales";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";

const FETCHED = "2026-12-12T00:00:00.000Z";

function ev(p: Partial<LostSaleEvidence> = {}): LostSaleEvidence {
  return {
    status: "settle_failed",
    httpStatusPaid: 502,
    errorReason: null,
    receiptSuccess: false,
    hasNonce: true,
    spentUnits: "1000",
    exactTransfers: 0,
    refusal: null,
    protocol: null,
    catalogNetwork: "eip155:8453",
    network: "eip155:8453",
    declaredAmount: null,
    declaredPayTo: null,
    accepts: [],
    payloadNonEmpty: null,
    hasTx: false,
    ...p,
  };
}

const report = summarizeLostSales(
  [
    {
      endpointId: "e-new",
      resourceKey: "shop.example/new",
      resourceUrl: "https://shop.example/new",
      attemptedAt: "2026-12-01T03:04:05Z",
      evidence: ev({ httpStatusPaid: 503 }),
    },
    {
      endpointId: "e-new",
      resourceKey: "shop.example/new",
      resourceUrl: "https://shop.example/new",
      attemptedAt: "2026-11-21T00:00:00Z",
      evidence: ev({ httpStatusPaid: 500 }),
    },
    {
      endpointId: "e-old",
      resourceKey: "shop.example/old",
      resourceUrl: "https://shop.example/old",
      attemptedAt: "2026-11-20T00:00:00Z",
      evidence: ev({ httpStatusPaid: 502 }),
    },
  ],
  FETCHED,
);

function facts(p: Partial<SellerRowFacts>): SellerRowFacts {
  return {
    endpointId: "b1",
    status: "settled",
    httpStatusPaid: 200,
    txHash: `0x${"ab".repeat(32)}`,
    attemptedAt: "2026-12-01T00:00:00Z",
    network: "eip155:8453",
    method: "GET",
    meta: null,
    schema: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    ...p,
  };
}

function assertSection(html: string): void {
  assert.match(html, new RegExp(LOST_SALES_HEADING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(html, /The paid request returned HTTP 5xx: 3/);
  assert.match(html, new RegExp(LOST_SALE_FIX.paid_5xx.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(html, /shop\.example\/new/);
  assert.match(html, /shop\.example\/old/);
  assert.match(html, /href="\/observatory\/e\/e-new\?purchase=2026-12-01T03/);
  assert.match(html, /2026-12-01 03:04 UTC/);
  assert.match(html, /left off this list/);
  assert.doesNotMatch(html, /not counted against you/i);
  assert.doesNotMatch(html, /\b(we|our|us|fraud|scam|blame)\b/i);
}

test("節そのもの: 件数・出品・最新の記録リンク・直し方。売り手側ではない行の枠は出さない", () => {
  const html = renderToStaticMarkup(createElement(SellerLostSalesSection, { report }));
  assertSection(html);
  assert.equal(renderToStaticMarkup(createElement(SellerLostSalesSection, { report: null })), "");
  assert.equal(
    renderToStaticMarkup(createElement(SellerLostSalesSection, { report: { ...report, categories: [] } })),
    "",
  );
});

test("Base の頁と他チェーンの頁の両方に同じ節が出る", () => {
  const detail = buildSellerDetail(
    "shop.example",
    [{ endpointId: "b1", resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", method: "GET", priceAmount: "1000" }],
    [facts({ endpointId: "b1" })],
    FETCHED,
  );
  const baseHtml = renderToStaticMarkup(
    createElement(SellerDetailView, { detail, page: 1, now: Date.parse(FETCHED), revalidateSec: 300, lostSales: report }),
  );
  assertSection(baseHtml);
  const baseBare = renderToStaticMarkup(
    createElement(SellerDetailView, { detail, page: 1, now: Date.parse(FETCHED), revalidateSec: 300 }),
  );
  assert.doesNotMatch(baseBare, /lost-sales-30d/);

  const other = buildSellerOtherChains(
    "edge.example",
    [
      {
        resourceKey: "edge.example/a",
        catalogNetwork: "eip155:4217",
        facts: facts({ endpointId: "g1", network: "eip155:4217", status: "settle_failed", httpStatusPaid: 500, txHash: null }),
      },
    ],
    FETCHED,
  );
  assert.ok(other);
  const otherHtml = renderToStaticMarkup(createElement(SellerOtherChainsView, { other, lostSales: report }));
  assertSection(otherHtml);
  const otherBare = renderToStaticMarkup(createElement(SellerOtherChainsView, { other }));
  assert.doesNotMatch(otherBare, /lost-sales-30d/);
});

test("頁は Base と他チェーンの両方へ lostSales を渡す", () => {
  const src = readFileSync("src/app/sellers/[host]/page.tsx", "utf8");
  const hits = src.match(/lostSales=\{lostSales\}/g) ?? [];
  assert.equal(hits.length, 2);
});

test("受けそこねの読みが投げても、頁全体を Reading the ledger failed にしない", () => {
  const src = readFileSync("src/app/sellers/[host]/page.tsx", "utf8");
  const start = src.indexOf("let data: SellerPageData;");
  const fatal = src.indexOf("Reading the ledger failed. Please reload in a minute.");
  assert.ok(start >= 0 && fatal > start);
  assert.doesNotMatch(src.slice(start, fatal), /getSellerLostSalesCached/);
  assert.match(src, /lostSalesUnreadable = true/);
});

test("節が読めないとき、頁の見出しは残り、節だけ読めないと書く", () => {
  const detail = buildSellerDetail(
    "shop.example",
    [{ endpointId: "b1", resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", method: "GET", priceAmount: "1000" }],
    [facts({ endpointId: "b1" })],
    FETCHED,
  );
  const html = renderToStaticMarkup(
    createElement(SellerDetailView, {
      detail,
      page: 1,
      now: Date.parse(FETCHED),
      revalidateSec: 300,
      lostSales: null,
      lostSalesUnreadable: true,
    }),
  );
  assert.match(html, /shop\.example/);
  assert.match(html, /This list could not be read\. Please reload in a minute\./);
  assert.doesNotMatch(html, /Reading the ledger failed/);
  assert.doesNotMatch(html, /did not complete/);
  assert.doesNotMatch(html, /Settle the payment/);

  const other = buildSellerOtherChains(
    "edge.example",
    [
      {
        resourceKey: "edge.example/a",
        catalogNetwork: "eip155:4217",
        facts: facts({ endpointId: "g1", network: "eip155:4217", status: "settle_failed", httpStatusPaid: 500, txHash: null }),
      },
    ],
    FETCHED,
  );
  assert.ok(other);
  const otherHtml = renderToStaticMarkup(
    createElement(SellerOtherChainsView, { other, lostSales: null, lostSalesUnreadable: true }),
  );
  assert.match(otherHtml, /edge\.example/);
  assert.match(otherHtml, /This list could not be read\. Please reload in a minute\./);
  assert.doesNotMatch(otherHtml, /Reading the ledger failed/);
});
