import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SellerNonBaseListingsSection } from "@/components/site/sellers/SellersViews";
import {
  buildSellerOtherChains,
  sellerLastBoughtHeadline,
  sellerNonBaseListings,
} from "@/lib/sellers/board";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";

// 2026-12-12: Base の出品がある host の頁に、Base 以外のチェーンにだけある出品が出なかった
// （xona: Base の最後の購入は 9/16、Solana の出品は 11/13〜12/11 に毎日 settled・HTTP 500）。
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const FETCHED = "2026-12-12T11:00:00.000Z";

function r(p: Partial<SellerRowFacts>): SellerRowFacts {
  return {
    endpointId: "e1", status: "settled", httpStatusPaid: 200, txHash: null, attemptedAt: "2026-12-11T13:32:08Z",
    network: "eip155:8453", method: "GET", meta: null, schema: null, unpaidStatus: null, selection: null, verifyReason: null, ...p,
  };
}

const other = buildSellerOtherChains(
  "api.xona.example",
  [
    { resourceKey: "api.xona.example/token/trending", catalogNetwork: SOL, facts: r({ endpointId: "s1", network: SOL, httpStatusPaid: 500 }) },
    // Base の出品の行（Base の頁に既に出ている）
    { resourceKey: "api.xona.example/base", catalogNetwork: "eip155:8453", facts: r({ endpointId: "b1", attemptedAt: "2026-09-16T00:01:31Z" }) },
    // カタログは Base・支払いは別チェーン（Base の行の otherChain として既に出る）
    { resourceKey: "api.xona.example/base2", catalogNetwork: "eip155:8453", facts: r({ endpointId: "b2", network: SOL }) },
    // カタログは Solana・支払いは Base（Base の頁には出ないので、ここに出す）
    { resourceKey: "api.xona.example/sol-paid-on-base", catalogNetwork: SOL, facts: r({ endpointId: "s3", network: "eip155:8453" }) },
    // カタログの network が分からず、購入行も network なし（どこのチェーンか言えないので出さない）
    { resourceKey: "api.xona.example/unknown", catalogNetwork: null, facts: r({ endpointId: "u1", network: null, status: "no_402", httpStatusPaid: null }) },
    // 支払い前に止まった他チェーンの出品（network なし）
    { resourceKey: "api.xona.example/unpaid", catalogNetwork: SOL, facts: r({ endpointId: "s2", network: null, status: "no_402", httpStatusPaid: null, attemptedAt: "2026-12-12T01:00:00Z" }) },
  ],
  FETCHED,
);

test("only listings whose catalog and purchase are both outside Base are added", () => {
  const extra = sellerNonBaseListings(other);
  assert.deepEqual(extra.map((l) => l.endpointId).sort(), ["s1", "s2", "s3"]);
  assert.deepEqual(sellerNonBaseListings(null), []);
  assert.equal(extra.find((l) => l.endpointId === "s3")?.chain, "Solana");
  assert.equal(extra.some((l) => l.chain === "Base"), false);
});

test("the title date is the newest settled purchase, and an unsettled newer row does not move it", () => {
  const extra = sellerNonBaseListings(other);
  const base = {
    listings: [],
    cacheView: {
      listingsTotal: 0,
      headline: { at: null, chain: null },
      otherChainSummary: null,
      deliveryCalendar: null,
      lastBoughtAt: "2026-09-16T00:01:31Z",
      lastBoughtChain: "Base",
    },
  };
  assert.deepEqual(sellerLastBoughtHeadline(base, extra), { at: "2026-12-11T13:32:08Z", chain: "Solana" });
  assert.deepEqual(sellerLastBoughtHeadline({ listings: [] }, extra), { at: "2026-12-11T13:32:08Z", chain: "Solana" });
  assert.deepEqual(sellerLastBoughtHeadline(base, []), { at: "2026-09-16T00:01:31Z", chain: "Base" });
  const failedOnly = extra.filter((l) => l.endpointId === "s2");
  assert.deepEqual(sellerLastBoughtHeadline(base, failedOnly), { at: "2026-09-16T00:01:31Z", chain: "Base" });
});

test("the section names the chain, links the record, shows HTTP 500, and is absent when empty", () => {
  const html = renderToStaticMarkup(createElement(SellerNonBaseListingsSection, { host: "api.xona.example", listings: sellerNonBaseListings(other) }));
  assert.match(html, /Listings on other chains/);
  assert.match(html, /Solana/);
  assert.match(html, /href="\/observatory\/e\/s1"/);
  assert.match(html, /HTTP 500/);
  assert.doesNotMatch(html, /\b(we|our)\b/i);
  assert.equal(renderToStaticMarkup(createElement(SellerNonBaseListingsSection, { host: "x", listings: [] })), "");
});

test("the Base seller page renders the section and uses it in the title", () => {
  const src = readFileSync("src/app/sellers/[host]/page.tsx", "utf8");
  assert.match(src, /<SellerNonBaseListingsSection host=\{detail\.host\} listings=\{nonBaseListings\} \/>/);
  assert.match(src, /sellerLastBoughtHeadline\(detail, nonBaseListings\)/);
});
