// 2026-12-25: 売り手 LP 導線（plan 頁の順・先頭行・h1/title・TrackedLink・paused の重複）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { createRoot } from "react-dom/client";
import { act } from "react";

import { SellerPlanArticle } from "@/app/sellers/plan/page";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import PriorityRetestLine from "@/app/sellers/[host]/PriorityRetestLine";
import TrackedLink from "@/components/site/TrackedLink";
import { SellerDetailView, sellerHeading, sellerPageTitle } from "@/components/site/sellers/SellersViews";
import { buildSellerDetail, sellerLastBoughtHeadline, sellerHeadline } from "@/lib/sellers/board";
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
  assert.match(html, /Is this your listing\?/);
  assert.match(html, /Ask vet402 to buy from it again, free/);
  assert.match(html, /With a seller plan, re-measure requests for this host are taken ahead of others/);
  assert.match(html, /The plan page lists the limits/);
  assert.doesNotMatch(html, /skip the queue/i);
  assert.match(html, /href="\/sellers\/plan\?host=shop\.example#free-remeasure"/);
  assert.match(html, /href="\/sellers\/plan\?host=shop\.example"/);
  assert.doesNotMatch(html, /href="\/sellers\/plan\?host=shop\.example#pay"/);
  assert.match(html, /See the seller plan: 29 USDC for 30 days/);
  assert.doesNotMatch(html, /Or ask for a free re-measure/);
  const t = flat(html);
  assert.ok(t.indexOf("ahead of others") < t.indexOf("29 USDC"));
});

test("2 /sellers/plan section order: covers, verdict, price table, pay, details, free; not reserve", () => {
  const html = flat(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status() })));
  const covers = html.indexOf("What the plan covers");
  const verdict = html.indexOf("Paying does not buy a better verdict");
  const table = html.indexOf("Paid to this host in the last 30 days");
  const pay = html.indexOf("Pay for this host");
  const details = html.indexOf("Pay from your own code");
  const free = html.indexOf("Ask for a free re-measure");
  assert.ok(covers > 0 && covers < table && table < verdict && verdict < pay && pay < details && details < free);
  assert.doesNotMatch(html, /Reserve a place/);
  assert.doesNotMatch(html, /Record interest/);
  const raw = renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status() }));
  assert.match(raw, /id="pay"/);
  assert.match(raw, /id="free-remeasure"/);
});

test("3 seller_plan interest form is gone from /sellers/plan source", () => {
  const src = readFileSync("src/app/sellers/plan/page.tsx", "utf8");
  assert.doesNotMatch(src, /interest="seller_plan"/);
  assert.match(src, /interest="seller_retest"/);
});

const PAUSED_FOUR = (body: string) => {
  assert.match(body, /one-off paid priority re-measure is paused/i);
  assert.match(body, /takes no payment/i);
  assert.match(body, /place ahead that comes with a seller plan is not affected/i);
  assert.match(body, /free re-measure.*stay open/i);
};

test("4 paused copy appears once per page in static markup", () => {
  const paused = /one-off paid priority re-measure is paused/gi;
  const planHost = flat(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status() })));
  assert.equal(planHost.match(paused)?.length, 1);
  PAUSED_FOUR(planHost);
  const planNoHost = flat(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "", status: null })));
  assert.equal(planNoHost.match(paused)?.length, 1);
  PAUSED_FOUR(planNoHost);
  const sellerPaused = flat(renderToStaticMarkup(createElement(PriorityRetestLine, { host: "shop.example", paused: true })));
  assert.equal(sellerPaused.match(paused)?.length, 1);
  PAUSED_FOUR(sellerPaused);
  const sellerOpen = flat(renderToStaticMarkup(createElement(PriorityRetestLine, { host: "shop.example", paused: false })));
  assert.equal(sellerOpen.match(paused)?.length ?? 0, 0);
  assert.match(sellerOpen, /Need a sooner re-measure/);
  const planOpen = flat(
    renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", status: status(), priorityRetestPaused: false })),
  );
  assert.equal(planOpen.match(paused)?.length ?? 0, 0);
  assert.match(planOpen, /Need a sooner purchase/);
  const sellersIndex = readFileSync("src/app/sellers/page.tsx", "utf8").replace(/\s+/g, " ");
  assert.equal(sellersIndex.match(paused)?.length, 1);
});

test("5 h1 and page title match last bought across chains when cache predates other chains", () => {
  const tx = `0x${"ab".repeat(32)}`;
  const listing = {
    endpointId: "e1",
    resourceKey: "k1",
    resourceUrl: "https://api.exa.ai/x",
    method: "GET",
    priceAmount: "1000",
  };
  const detail = buildSellerDetail(
    "api.exa.ai",
    [listing],
    [
      {
        endpointId: "e1",
        status: "settled",
        httpStatusPaid: 200,
        txHash: tx,
        attemptedAt: "2026-11-28T12:00:00Z",
        network: "eip155:8453",
        method: "GET",
        meta: null,
        schema: null,
        unpaidStatus: null,
        selection: null,
        verifyReason: null,
      },
    ],
    "2026-12-24T00:00:00Z",
  );
  detail.cacheView = {
    listingsTotal: 1,
    headline: sellerHeadline(detail),
    otherChainSummary: null,
    deliveryCalendar: null,
    lastBoughtAt: "2026-11-28T12:00:00Z",
    lastBoughtChain: "Base",
  };
  const extra = [
    {
      endpointId: "e1",
      resourceKey: "k1",
      chain: "Arbitrum One",
      latest: { facts: { status: "settled", attemptedAt: "2026-12-24T00:00:00Z" } },
    },
  ] as unknown as Parameters<typeof sellerLastBoughtHeadline>[1];
  const bought = sellerLastBoughtHeadline(detail, extra);
  const day = bought.at?.slice(0, 10) ?? "";
  assert.equal(bought.at, "2026-12-24T00:00:00Z");
  assert.equal(bought.chain, "Arbitrum One");
  const title = sellerPageTitle("api.exa.ai", bought.at);
  assert.equal(day, "2026-12-24");
  const viewHtml = renderToStaticMarkup(
    createElement(SellerDetailView, {
      detail,
      page: 1,
      now: Date.parse("2026-12-24T12:00:00Z"),
      revalidateSec: 3600,
      lastBoughtHeadline: bought,
    }),
  );
  const h1Text = flat(viewHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "");
  assert.match(h1Text, /last bought 2026-12-24 on Arbitrum One/);
  assert.match(title, /last bought 2026-12-24/);
  assert.match(h1Text, /2026-12-24/);
  assert.match(title, /2026-12-24/);
  const attempt = sellerHeadline(detail);
  assert.equal(attempt.at, "2026-11-28T12:00:00Z");
  assert.notEqual(h1Text, sellerHeading("api.exa.ai", attempt.at, attempt.chain));
});

test("6 TrackedLink: left and middle click count once each; right click does not", async (t) => {
  const events: { e: string; p: string; r: string }[] = [];
  const dom = new JSDOM("<!doctype html><html><body><div id=root></div></body></html>", {
    url: "https://vet402.com/pricing",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const g = globalThis as unknown as Record<string, unknown>;
  const keys = ["window", "document", "self", "MouseEvent", "navigator", "IS_REACT_ACT_ENVIRONMENT", "fetch"];
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  t.after(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete g[k];
    }
  });
  g.window = window;
  g.document = window.document;
  g.self = window;
  g.MouseEvent = window.MouseEvent;
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  window.navigator.sendBeacon = () => false;
  globalThis.fetch = async (_input, init) => {
    try {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      if (body?.e) events.push(body);
    } catch {
      /* ignore */
    }
    return new Response(null, { status: 204 });
  };

  const rootEl = window.document.getElementById("root")!;
  const root = createRoot(rootEl);
  await act(async () => {
    root.render(
      // eslint-disable-next-line react/no-children-prop -- createRoot render; third-arg children disagrees with TrackedLink's typed props
      createElement(TrackedLink, {
        href: "/sellers/plan",
        event: "seller_plan_click",
        props: { target: "pricing" },
        children: "Plan",
      }),
    );
  });
  const link = rootEl.querySelector("a")!;
  link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  link.dispatchEvent(new window.MouseEvent("auxclick", { bubbles: true, button: 1 }));
  link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0, detail: 0 }));
  link.dispatchEvent(new window.MouseEvent("auxclick", { bubbles: true, button: 2 }));
  link.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, button: 2 }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(events.filter((e) => e.e === "seller_plan_click").length, 3);
  assert.equal(sellerPlanClickSource("pricing"), "pricing");
  assert.ok(SELLER_PLAN_CLICK_PLACEMENTS.has("rely_facts"));
  const src = readFileSync("src/components/site/TrackedLink.tsx", "utf8");
  assert.match(src, /e\.button === 1/);
  assert.match(src, /e\.button !== 0/);
  assert.match(src, /onAuxClick=\{onAuxClick\}/);
  assert.doesNotMatch(src, /onContextMenu/);
  await act(async () => root.unmount());
  await new Promise((r) => setTimeout(r, 20));
});
