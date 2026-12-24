// 2026-12-25: 売り手 LP 導線（plan 頁の順・先頭行・h1/title・TrackedLink・paused の重複）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SellerPlanArticle } from "@/app/sellers/plan/page";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import PriorityRetestLine from "@/app/sellers/[host]/PriorityRetestLine";
import { sellerHeading } from "@/components/site/sellers/SellersViews";
import {
  sellerLastBoughtHeadline,
  sellerHeadline,
  type SellerDetail,
} from "@/lib/sellers/board";
import { sellerPlanClickSource, SELLER_PLAN_CLICK_PLACEMENTS } from "@/lib/site/event-sources";
import type { SellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const flat = (html: string) => text(html);

function status(over: Partial<SellerPlanHostStatus> = {}): SellerPlanHostStatus {
  return {
    host: "shop.example",
    offer: { tier: "99", usd: "99", amountAtomic: "99000000" },
    buyable: "yes",
    activeUntil: null,
    ...over,
  };
}

test("1 seller page line: benefits before price, separate free and plan links", () => {
  const html = renderToStaticMarkup(createElement(SellerPlanLine, { host: "shop.example", offer: { tier: "29", usd: "29" } }));
  assert.match(html, /takes re-measure requests for your host ahead of others/);
  assert.match(html, /href="\/sellers\/plan\?host=shop\.example#free-remeasure"/);
  assert.match(html, /href="\/sellers\/plan\?host=shop\.example#pay"/);
  assert.match(html, /Seller plan: 29 USDC for 30 days/);
  assert.doesNotMatch(html, /Or ask for a free re-measure/);
  const t = flat(html);
  assert.ok(t.indexOf("ahead of others") < t.indexOf("29 USDC"));
});

test("2 /sellers/plan section order: covers, price table, pay, free; not reserve", () => {
  const html = flat(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status() })));
  const covers = html.indexOf("What the plan covers");
  const table = html.indexOf("Paid to this host in the last 30 days");
  const pay = html.indexOf("Pay for this host");
  const free = html.indexOf("Ask for a free re-measure");
  assert.ok(covers > 0 && covers < table && table < pay && pay < free);
  assert.doesNotMatch(html, /Reserve a place/);
  assert.doesNotMatch(html, /Record interest/);
  assert.match(html, /Pay from your own code/);
});

test("3 seller_plan interest form is gone from /sellers/plan source", () => {
  const src = readFileSync("src/app/sellers/plan/page.tsx", "utf8");
  assert.doesNotMatch(src, /interest="seller_plan"/);
  assert.match(src, /interest="seller_retest"/);
});

test("4 paused copy appears once per page in static markup", () => {
  const paused = /one-off paid priority re-measure is paused/gi;
  const plan = flat(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status() })));
  assert.equal(plan.match(paused)?.length, 1);
  const seller = flat(renderToStaticMarkup(createElement(PriorityRetestLine, { host: "shop.example" })));
  assert.equal(seller.match(paused)?.length, 1);
  const sellersIndex = readFileSync("src/app/sellers/page.tsx", "utf8").replace(/\s+/g, " ");
  assert.equal(sellersIndex.match(paused)?.length, 1);
});

test("5 h1 date matches last bought across chains, not Base-only attempt", () => {
  const detail = {
    summary: { lastAttemptAt: "2026-11-28T12:00:00Z" },
    listings: [
      {
        latest: { facts: { status: "settled", attemptedAt: "2026-11-28T12:00:00Z" } },
        earlier: [],
        otherChain: null,
      },
    ],
  } as unknown as SellerDetail;
  const extra = [
    {
      endpointId: "e1",
      resourceKey: "k1",
      chain: "Arbitrum One",
      latest: { facts: { status: "settled", attemptedAt: "2026-12-24T00:00:00Z" } },
    },
  ] as unknown as Parameters<typeof sellerLastBoughtHeadline>[1];
  const bought = sellerLastBoughtHeadline(detail, extra);
  assert.equal(bought.at, "2026-12-24T00:00:00Z");
  assert.equal(bought.chain, "Arbitrum One");
  const h1 = sellerHeading("api.exa.ai", bought.at, bought.chain);
  assert.match(h1, /last bought 2026-12-24 on Arbitrum One/);
  const attempt = sellerHeadline(detail);
  assert.equal(attempt.at, "2026-11-28T12:00:00Z");
  assert.notEqual(h1, sellerHeading("api.exa.ai", attempt.at, attempt.chain));
});

test("6 TrackedLink: left and middle click count once each; right click does not double left", () => {
  const src = readFileSync("src/components/site/TrackedLink.tsx", "utf8");
  assert.match(src, /e\.button === 1/);
  assert.match(src, /onAuxClick=\{onAuxClick\}/);
  assert.equal(sellerPlanClickSource("pricing"), "pricing");
  assert.ok(SELLER_PLAN_CLICK_PLACEMENTS.has("rely_facts"));
  assert.doesNotMatch(src, /onContextMenu/);
});