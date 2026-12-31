// seller_page_views_daily — host は path から取る（props は送られない）。
// 一覧・表が無いときの 204・site_events_daily・400 日の境界は、DB が無くても skip しない。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __setDbForTests } from "@/lib/db/client";
import { sellerHostResourceKeyMatches } from "@/lib/sellers/host";
import { sellerPageViewHost } from "@/lib/site-events";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

test("sellerPageViewHost: 小文字・前後空白・ポート無しに揃える", () => {
  assert.equal(sellerPageViewHost("/sellers/%20Shop.Example:443%20"), "shop.example");
  assert.equal(sellerPageViewHost("/sellers/Shop.Example:443/"), "shop.example");
  assert.equal(sellerPageViewHost("/sellers/shop.example?utm=1"), "shop.example");
});

test("sellerPageViewHost: 空・長すぎ・制御文字・静的パスは数えない", () => {
  assert.equal(sellerPageViewHost("/sellers/"), null);
  assert.equal(sellerPageViewHost("/sellers/%20%20"), null);
  assert.equal(sellerPageViewHost(`/sellers/${"a".repeat(254)}`), null);
  assert.equal(sellerPageViewHost("/sellers/bad%0Ahost"), null);
  assert.equal(sellerPageViewHost("/sellers/bad%00host"), null);
  assert.equal(sellerPageViewHost("/sellers/plan"), null);
  assert.equal(sellerPageViewHost("/sellers/fix-first"), null);
  assert.equal(sellerPageViewHost("/sellers/plan?host=shop.example"), null);
  assert.equal(sellerPageViewHost("/watch"), null);
  assert.equal(sellerPageViewHost("/x402/sellers/shop.example"), null);
});

test("privacy page: one sentence on per-host daily seller page visits", () => {
  const privacy = readFileSync(new URL("../src/app/legal/privacy/page.tsx", import.meta.url), "utf8");
  const start = privacy.indexOf("For a host on the seller list");
  assert.ok(start >= 0);
  // その文の終わりまで。後ろに続く日次の合計の文は tests/privacy-usage-1231.test.ts が見る。
  const end = privacy.indexOf("older than 400 days.", start);
  assert.ok(end > start && end < privacy.indexOf("</li>", start));
  const sentence = privacy.slice(start, end + "older than 400 days.".length);
  assert.match(sentence, /seller_page_views_daily/);
  assert.match(sentence, /400 days/);
  assert.doesNotMatch(sentence, /\b(we|our|us)\b/i);
  assert.doesNotMatch(sentence, /[;—–-]/);
});

type EndpointFixture = {
  resourceKey: string;
  network: string;
  status: string;
  publicPurchase: boolean;
};

const LISTED_FIXTURE: EndpointFixture[] = [
  { resourceKey: "shop.example/a", network: "eip155:8453", status: "active", publicPurchase: false },
  { resourceKey: "edge.example/a", network: "eip155:5042", status: "active", publicPurchase: true },
  { resourceKey: "quiet.example/x", network: "eip155:5042", status: "active", publicPurchase: false },
];

function flattenSql(node: unknown, text: string[], params: unknown[]): void {
  if (node == null) return;
  // drizzle の束縛値は queryChunks の中の string そのもの。StringChunk の中の文は下で繋ぐ。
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
  return (
    text.includes("e.status = 'active'") &&
    networks.length >= 2 &&
    text.includes("x402_l1_purchases") &&
    text.includes("blind_until")
  );
}

function listedInFixture(host: string, predicates: boolean): boolean {
  return LISTED_FIXTURE.some((row) => {
    if (!sellerHostResourceKeyMatches(row.resourceKey, host)) return false;
    if (!predicates) return true;
    const base = row.status === "active" && (row.network === "eip155:8453" || row.network === "base");
    return base || row.publicPurchase;
  });
}

type ViewState = {
  views: { day: string; host: string; count: number }[];
  siteEvents: unknown[][];
  listing: { text: string; params: unknown[] }[];
  sellerInserts: number;
  queries: string[];
  failRead: boolean;
  hideSellerTable: boolean;
};

function viewDb(state: ViewState) {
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
      state.queries.push(sql.text);
      if (sql.text.includes("INSERT INTO site_events_daily")) {
        state.siteEvents.push(sql.params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.text.includes("INSERT INTO seller_page_views_daily")) {
        state.sellerInserts += 1;
        if (state.hideSellerTable) {
          throw Object.assign(new Error('relation "seller_page_views_daily" does not exist'), { code: "42P01" });
        }
        const day = sql.params.find((param) => typeof param === "string" && /^\d{4}-\d{2}-\d{2}$/.test(param));
        const host = hostParam(sql.params);
        const found = state.views.find((row) => row.day === day && row.host === host);
        if (found) found.count += 1;
        else state.views.push({ day: String(day), host: String(host), count: 1 });
        return { rows: [], rowCount: 1 };
      }
      if (sql.text.includes("FROM x402_endpoints") && sql.text.includes("LIMIT 1")) {
        state.listing.push(sql);
        if (state.failRead) throw new Error("seller host read failed");
        const host = hostParam(sql.params);
        const hit = host !== null && listedInFixture(host, listingPredicates(sql.text, sql.params));
        return { rows: hit ? [{ listed: 1 }] : [] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

function freshViewState(): ViewState {
  return {
    views: [],
    siteEvents: [],
    listing: [],
    sellerInserts: 0,
    queries: [],
    failRead: false,
    hideSellerTable: false,
  };
}

async function postSellerView(path: string): Promise<Response> {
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
        "x-forwarded-for": "203.0.113.50",
      },
      body: JSON.stringify({ e: "seller_page_view", p: path, r: "internal" }),
    }) as never,
  );
  await Promise.all(pending);
  return res;
}

function sellerEventCount(state: ViewState): number {
  return state.siteEvents.filter((params) => params.includes("seller_page_view") && params.includes("/sellers/[host]")).length;
}

test("一覧にある host は 1 件の存在確認で数え、site_events_daily が 1 増える", async () => {
  const state = freshViewState();
  __setDbForTests(viewDb(state));
  const res = await postSellerView("/sellers/%20Shop.Example:443%20");
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(state.listing.length, 1);
  const listing = state.listing[0]!;
  assert.equal(listingPredicates(listing.text, listing.params), true);
  assert.match(listing.text, /LIKE/);
  assert.equal(hostParam(listing.params), "shop.example");
  assert.equal(state.queries.some((query) => /GROUP BY/.test(query) || /AS listings/.test(query)), false);
  assert.equal(state.views.filter((row) => row.host === "shop.example").reduce((sum, row) => sum + row.count, 0), 1);
  assert.equal(sellerEventCount(state), 1);
  assert.equal(state.siteEvents.some((params) => params.includes("shop.example")), false);

  const again = await postSellerView("/sellers/shop.example");
  assert.equal(again.status, 204);
  assert.equal(state.views.filter((row) => row.host === "shop.example").reduce((sum, row) => sum + row.count, 0), 2);
  assert.equal(sellerEventCount(state), 2);

  const edge = await postSellerView("/sellers/edge.example");
  assert.equal(edge.status, 204);
  assert.equal(state.views.filter((row) => row.host === "edge.example").reduce((sum, row) => sum + row.count, 0), 1);
  assert.equal(sellerEventCount(state), 3);
});

test("一覧に無い host は seller_page_views_daily を増やさない", async () => {
  const state = freshViewState();
  __setDbForTests(viewDb(state));
  await postSellerView("/sellers/shop.example");
  const before = state.views.map((row) => ({ ...row }));
  const eventsBefore = sellerEventCount(state);
  for (const path of ["/sellers/quiet.example", "/sellers/nobody.example", "/sellers/", "/sellers/bad%00host"]) {
    const res = await postSellerView(path);
    assert.equal(res.status, 204, path);
  }
  assert.deepEqual(state.views, before);
  assert.equal(sellerEventCount(state), eventsBefore + 3);
});

test("seller_page_views_daily が無いとき POST は 204 で site_events_daily だけ増える", async () => {
  const state = freshViewState();
  state.hideSellerTable = true;
  __setDbForTests(viewDb(state));
  const res = await postSellerView("/sellers/shop.example");
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(state.sellerInserts, 1);
  assert.equal(state.views.length, 0);
  assert.equal(sellerEventCount(state), 1);
});

test("一覧の読み取りが失敗したら seller_page_views_daily に入れない", async () => {
  const state = freshViewState();
  state.failRead = true;
  __setDbForTests(viewDb(state));
  const res = await postSellerView("/sellers/shop.example");
  assert.equal(res.status, 204);
  assert.equal(state.listing.length, 1);
  assert.equal(state.sellerInserts, 0);
  assert.equal(state.views.length, 0);
  assert.equal(sellerEventCount(state), 1);
});

test("seller_page_views_daily は 400 日より古い行だけ消し、隣の表は残す", async () => {
  const fixed = Date.parse("2026-12-12T15:00:00.000Z");
  const sellerRows = [
    { day: "2025-11-06", host: "old.example", count: 2 },
    { day: "2025-11-07", host: "keep.example", count: 3 },
  ];
  const neighbor = [{ day: "2026-12-12", event: "page_view", path: "/pricing", source: "direct", count: 7 }];
  const now = Date.now;
  Date.now = () => fixed;
  __setDbForTests({
    delete: () => ({
      where: () => ({
        returning: async () => [],
      }),
    }),
    execute: async (q: unknown) => {
      const sql = sqlOf(q);
      if (sql.text.includes("DELETE FROM site_events_daily")) {
        neighbor.splice(0, neighbor.length);
        return { rowCount: 1 };
      }
      if (sql.text.includes("DELETE FROM seller_page_views_daily")) {
        const cutoff = sql.params.find((param) => typeof param === "string" && /^\d{4}-\d{2}-\d{2}$/.test(param));
        assert.equal(typeof cutoff, "string");
        const before = sellerRows.length;
        for (let i = sellerRows.length - 1; i >= 0; i--) {
          const day = sellerRows[i]!.day;
          const drop = /WHERE day <=/.test(sql.text) ? day <= String(cutoff) : day < String(cutoff);
          if (drop) sellerRows.splice(i, 1);
        }
        return { rowCount: before - sellerRows.length };
      }
      return { rowCount: 0 };
    },
  });
  try {
    const { purgeExpiredLogs, SELLER_PAGE_VIEW_RETENTION_DAYS } = await import("@/lib/cron/log-retention");
    assert.equal(SELLER_PAGE_VIEW_RETENTION_DAYS, 400);
    const result = await purgeExpiredLogs();
    assert.equal(result.sellerPageViewsDeleted, 1);
    assert.deepEqual(
      sellerRows.map((row) => row.host),
      ["keep.example"],
    );
    assert.deepEqual(neighbor, [{ day: "2026-12-12", event: "page_view", path: "/pricing", source: "direct", count: 7 }]);
  } finally {
    Date.now = now;
  }
});
