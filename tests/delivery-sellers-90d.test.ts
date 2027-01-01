// GET /api/v1/delivery/sellers.json?window_days=90（route・DB なし）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

let ipSeq = 0;
const freshIp = () => `198.51.100.${++ipSeq % 250}`;

async function get(query = "", ip = freshIp()) {
  const { GET, HEAD } = await import("@/app/api/v1/delivery/sellers.json/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest(`http://localhost:3000/api/v1/delivery/sellers.json${query}`, { headers: { "x-real-ip": ip } });
  const res = query.startsWith("?HEAD") ? await HEAD(req) : await GET(req);
  const text = await res.text();
  return { res, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

function rateLimitFakeDb() {
  const buckets = new Map<string, { count: number; resetAt: Date }>();
  return {
    insert: (table: unknown) => ({
      values: (v: { bucketKey: string; count: number; resetAt: Date }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            assert.equal(table, ipRateLimits);
            const now = Date.now();
            const cur = buckets.get(v.bucketKey);
            const next =
              !cur || cur.resetAt.getTime() <= now ? { count: 1, resetAt: v.resetAt } : { count: cur.count + 1, resetAt: cur.resetAt };
            buckets.set(v.bucketKey, next);
            return [{ bucketKey: v.bucketKey, count: next.count, resetAt: next.resetAt }];
          },
        }),
      }),
    }),
  };
}

test("parseDeliverySellersQuery: window_days=90 → windowDays 90", async () => {
  const { parseDeliverySellersQuery } = await import("@/lib/delivery/sellers-feed-query");
  const q = parseDeliverySellersQuery(new URLSearchParams("window_days=90"));
  assert.ok(typeof q !== "string");
  assert.equal(q.windowDays, 90);
});

test("invalid cursor {} is invalid_query, not cursor_window_mismatch", async () => {
  for (const q of ["?cursor=%7B%7D", "?window_days=30&cursor=%7B%7D"]) {
    const { res, json } = await get(q);
    assert.equal(res.status, 400, q);
    assert.equal(json?.error, "invalid_query", q);
  }
});

test("window_days invalid values → 400", async () => {
  for (const q of ["?window_days=7", "?window_days=60", "?window_days=90.0", "?window_days=", "?window_days=30&window_days=90"]) {
    const { res, json } = await get(q);
    assert.equal(res.status, 400, q);
    assert.equal(json?.error, "invalid_query", q);
  }
});

test("window_days=90 with min_delivered → 400 min_delivered_unsupported", async () => {
  const { res, json } = await get("?window_days=90&min_delivered=1");
  assert.equal(res.status, 400);
  assert.equal(json?.error, "min_delivered_unsupported");
});

test("cursor from 30d used with window_days=90 → 400", async () => {
  const { encodeFeedCursor } = await import("@/lib/delivery/sellers-feed-query");
  const cur = encodeFeedCursor({ url: "https://a.example/", method: "GET", network: "eip155:8453", endpoint_id: "x" });
  const { res, json } = await get(`?window_days=90&cursor=${encodeURIComponent(cur)}`);
  assert.equal(res.status, 400);
  assert.equal(json?.error, "cursor_window_mismatch");
});

test("30d paginate next_cursor has no window_days key", async () => {
  const sellersFeed = await import("@/lib/delivery/sellers-feed");
  const { decodeFeedCursor } = await import("@/lib/delivery/sellers-feed-query");
  const base = {
    url: "https://page.example/",
    method: "GET",
    network: "eip155:8453",
    endpoint_id: "a",
    listed_in: "bazaar",
    price_usd: 0.01,
    bazaar_payers_30d: null,
    paid_attempts_30d: 1,
    delivered_30d: 1,
    settled_not_delivered_30d: 0,
    last_attempt_at_30d: "2026-01-01T00:00:00.000Z",
    last_delivered_at_30d: "2026-01-01T00:00:00.000Z",
    last_delivered_network_30d: "eip155:8453",
    last_delivered_pay_to_30d: "0x1111111111111111111111111111111111111111",
    last_delivered_tx_30d: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    record_url: "https://vet402.com/observatory/e/a",
    host: "page.example",
    policy_allows: [],
    listing_network: "eip155:8453",
    window_purchase_networks: ["eip155:8453"],
  } satisfies import("@/lib/delivery/sellers-feed").DeliveryFeedRow;
  const { next_cursor } = sellersFeed.paginateDeliveryFeedRows(
    [base, { ...base, url: "https://page2.example/", endpoint_id: "b" }],
    null,
    1,
  );
  assert.ok(next_cursor);
  const payload = JSON.parse(Buffer.from(next_cursor!, "base64url").toString("utf8")) as Record<string, unknown>;
  assert.ok(!Object.hasOwn(payload, "window_days"));
});

test("encodeFeedCursor: 30d cursor payload has no window_days key", async () => {
  const { encodeFeedCursor } = await import("@/lib/delivery/sellers-feed-query");
  const cur = encodeFeedCursor({
    url: "https://cursor-30.example/",
    method: "GET",
    network: "eip155:8453",
    endpoint_id: "ep-1",
  });
  const payload = JSON.parse(Buffer.from(cur, "base64url").toString("utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(payload).sort(), ["endpoint_id", "method", "network", "url"]);
});

test("HEAD on window_days=90 succeeds", async () => {
  const { DELIVERY_FEED_90_WINDOW_DAYS } = await import("@/lib/delivery/sellers-feed-90d");
  const { setDeliveryFeedCachedForTest } = await import("@/lib/delivery/cached");
  __setDbForTests(rateLimitFakeDb());
  setDeliveryFeedCachedForTest(async () => ({
    as_of: "2027-01-01T00:00:00.000Z",
    window_days: DELIVERY_FEED_90_WINDOW_DAYS,
    method_url: "https://vet402.com/observatory/methodology",
    license: "CC-BY-4.0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    row_count: 0,
    total_rows: 0,
    next_cursor: null,
    rows: [],
  }));
  try {
    const { HEAD } = await import("@/app/api/v1/delivery/sellers.json/route");
    const { NextRequest } = await import("next/server");
    const res = await HEAD(
      new NextRequest("http://localhost:3000/api/v1/delivery/sellers.json?window_days=90", { headers: { "x-real-ip": freshIp() } }),
    );
    assert.equal(res.status, 200);
  } finally {
    setDeliveryFeedCachedForTest(null);
    __setDbForTests(null);
  }
});
test("90 日の絞り込みは、届いた購入と公開してよい購入だけを見る", () => {
  const src = readFileSync(new URL("../src/lib/delivery/sellers-feed-90d.ts", import.meta.url), "utf8");
  const start = src.indexOf("SELECT DISTINCT ON (");
  assert.ok(start > 0);
  const picked = src.slice(start, src.indexOf("ORDER BY", start));
  assert.match(picked, /AND \$\{sql\.raw\(deliveredPredicate\("pu"\)\)\}/);
  assert.match(picked, /AND \$\{sql\.raw\(publicPurchaseVisible\("pu"\)\)\}/);
  // 購入の表を読むのは、この選び方の 1 か所だけ（条件の無い読み方が増えていない）。
  assert.equal(src.split("FROM x402_l1_purchases").length - 1, 1);
});
