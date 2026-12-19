// seller_plan_host_view — /sellers/plan?host= で一覧にある host だけ site_events_daily に足す（公開集計には出さない）。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __setDbForTests } from "@/lib/db/client";
import { sellerHostResourceKeyMatches } from "@/lib/sellers/host";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

type EndpointFixture = {
  resourceKey: string;
  network: string;
  status: string;
  publicPurchase: boolean;
};

const LISTED_FIXTURE: EndpointFixture[] = [
  { resourceKey: "shop.example/a", network: "eip155:8453", status: "active", publicPurchase: false },
];

function flattenSql(node: unknown, text: string[], params: unknown[]): void {
  if (node == null) return;
  if (typeof node === "string" || node instanceof String) {
    const value = String(node);
    params.push(value);
    text.push(value);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) flattenSql(item, text, params);
    return;
  }
  if (typeof node !== "object") return;
  const o = node as { value?: unknown; queryChunks?: unknown[]; encoder?: unknown };
  if ("encoder" in o && "value" in o) {
    params.push(o.value);
    text.push("?");
    return;
  }
  if (Array.isArray(o.queryChunks)) {
    flattenSql(o.queryChunks, text, params);
    return;
  }
  if (Array.isArray(o.value) && o.value.every((part) => typeof part === "string")) {
    text.push(o.value.join(""));
  }
}

function sqlOf(q: unknown): { text: string; params: unknown[] } {
  const text: string[] = [];
  const params: unknown[] = [];
  flattenSql(q, text, params);
  return { text: text.join("").replace(/\s+/g, " ").trim(), params };
}

function hostParam(params: unknown[]): string | null {
  for (const param of params) {
    if (typeof param === "string" && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(param) && param.includes(".")) {
      return param;
    }
  }
  return null;
}

function listingPredicates(text: string, params: unknown[]): boolean {
  const networks = params.filter((param) => param === "eip155:8453" || param === "base");
  return text.includes("e.status = 'active'") && networks.length >= 2;
}

function listedInFixture(host: string, predicates: boolean): boolean {
  return LISTED_FIXTURE.some((row) => {
    if (!sellerHostResourceKeyMatches(row.resourceKey, host)) return false;
    if (!predicates) return true;
    const base = row.status === "active" && (row.network === "eip155:8453" || row.network === "base");
    return base || row.publicPurchase;
  });
}

type PlanState = {
  siteEvents: unknown[][];
  listing: number;
  failRead: boolean;
};

function planDb(state: PlanState) {
  return {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [],
        }),
      }),
    }),
    execute: async (q: unknown) => {
      const sql = sqlOf(q);
      if (sql.text.includes("INSERT INTO site_events_daily")) {
        state.siteEvents.push(sql.params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.text.includes("FROM x402_endpoints") && sql.text.includes("LIMIT 1")) {
        state.listing += 1;
        if (state.failRead) throw new Error("seller host read failed");
        const host = hostParam(sql.params);
        const hit = host !== null && listedInFixture(host, listingPredicates(sql.text, sql.params));
        return { rows: hit ? [{ listed: 1 }] : [] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

async function postPlanHostView(body: { e: string; p: string; r: string }): Promise<Response> {
  const { POST } = await import("../src/app/api/v1/site-events/route");
  const pending: Promise<unknown>[] = [];
  setAfterResponseSchedulerForTest((fn) => {
    pending.push(Promise.resolve().then(fn));
  });
  const res = await POST(
    new Request("http://localhost/api/v1/site-events", {
      method: "POST",
      headers: {
        "user-agent": "Mozilla/5.0",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }) as never,
  );
  await Promise.all(pending);
  return res;
}

function planHostRows(state: PlanState): unknown[][] {
  return state.siteEvents.filter(
    (params) => params.includes("seller_plan_host_view") && params.includes("/sellers/plan") && params.includes("shop.example"),
  );
}

test("一覧の host は seller_plan_host_view で source に host を載せ、page_view は別", async () => {
  const state: PlanState = { siteEvents: [], listing: 0, failRead: false };
  __setDbForTests(planDb(state));
  await postPlanHostView({ e: "page_view", p: "/sellers/plan", r: "direct" });
  await postPlanHostView({ e: "seller_plan_host_view", p: "/sellers/plan", r: "shop.example" });
  assert.equal(planHostRows(state).length, 1);
  const pageViews = state.siteEvents.filter((p) => p.includes("page_view") && p.includes("/sellers/plan"));
  assert.equal(pageViews.length, 1);
});

test("一覧に無い host・不正・path 違いは seller_plan_host_view を書かない", async () => {
  const state: PlanState = { siteEvents: [], listing: 0, failRead: false };
  __setDbForTests(planDb(state));
  for (const body of [
    { e: "seller_plan_host_view", p: "/sellers/plan", r: "nobody.example" },
    { e: "seller_plan_host_view", p: "/sellers/plan", r: "<script>" },
    { e: "seller_plan_host_view", p: "/sellers/plan", r: "" },
    { e: "seller_plan_host_view", p: "/watch", r: "shop.example" },
  ]) {
    await postPlanHostView(body);
  }
  assert.equal(
    state.siteEvents.filter((p) => p.includes("seller_plan_host_view")).length,
    0,
  );
  assert.equal(state.listing, 1);
});

test("公開集計の SQL は event = page_view だけを読む", () => {
  const pub = readFileSync(new URL("../src/lib/stats/public-stats.ts", import.meta.url), "utf8");
  const referral = readFileSync(new URL("../src/lib/site-referral-stats.ts", import.meta.url), "utf8");
  const interest = readFileSync(new URL("../src/lib/site-interest-stats.ts", import.meta.url), "utf8");
  assert.match(pub, /event = 'page_view'/);
  assert.doesNotMatch(pub, /seller_plan_host_view/);
  assert.doesNotMatch(referral, /seller_plan_host_view/);
  assert.doesNotMatch(interest, /seller_plan_host_view/);
});