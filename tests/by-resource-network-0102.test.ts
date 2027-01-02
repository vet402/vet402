// GET /api/v1/delivery/by-resource?network=（2027-01-02）
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/by-resource-network-0102.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";
import { pickFeedRowStrictNetwork } from "@/lib/delivery/bazaar-read";
import { resetDeliveryFeedCacheForTest, seedDeliveryFeedCacheForTest } from "@/lib/delivery/sellers-feed-cache";
import { type DeliveryFeedRow } from "@/lib/delivery/sellers-feed";

const AS_OF = "2026-11-25T12:00:00.000Z";
const BASE = "eip155:8453";
const CELO = "eip155:42220";
const DUAL_URL = "https://dual-net-by-resource-0102.example/api";
const BASE_ONLY_URL = "https://base-only-by-resource-0102.example/api";
const SPLIT_URL = "https://split-method-by-resource-0102.example/api";
const GOLDEN_NO_NETWORK_URL = "https://golden-no-network-0102.example/api";
const FAKE_IP = "203.0.113.77";

function mockFeedRow(partial: Partial<DeliveryFeedRow> & Pick<DeliveryFeedRow, "url" | "method" | "endpoint_id">): DeliveryFeedRow {
  return {
    network: BASE,
    price_usd: 0.01,
    listed_in: "bazaar",
    bazaar_payers_30d: 3,
    paid_attempts_30d: 4,
    delivered_30d: 2,
    settled_not_delivered_30d: 1,
    last_attempt_at_30d: "2026-11-20T14:02:11Z",
    last_delivered_at_30d: "2026-11-19T10:00:00Z",
    last_delivered_network_30d: null,
    last_delivered_pay_to_30d: null,
    last_delivered_tx_30d: null,
    record_url: `https://vet402.com/observatory/e/${partial.endpoint_id}`,
    listing_network: partial.listing_network ?? partial.network ?? BASE,
    window_purchase_networks: [partial.network ?? BASE],
    host: "example.com",
    policy_allows: [],
    ...partial,
  };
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
    execute: async () => ({ rows: [] }),
  };
}

async function withSeededFeed<T>(rows: DeliveryFeedRow[], fn: (get: (query: string) => Promise<{ status: number; text: string; json: Record<string, unknown> }>) => Promise<T>): Promise<T> {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(rateLimitFakeDb() as never);
  resetDeliveryFeedCacheForTest();
  seedDeliveryFeedCacheForTest({ as_of: AS_OF, rows }, 0);
  const { GET } = await import("@/app/api/v1/delivery/by-resource/route");
  const get = async (query: string) => {
    const res = await GET(
      new NextRequest(`http://localhost/api/v1/delivery/by-resource?${query}`, {
        headers: { "x-forwarded-for": FAKE_IP },
      }),
    );
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  try {
    return await fn(get);
  } finally {
    __setDbForTests(null);
    resetDeliveryFeedCacheForTest();
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
}

test("2網の URL: network 無しは掲載網、base と celo は各網の paidAttempts", async () => {
  await withSeededFeed(
    [
      mockFeedRow({
        endpoint_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1",
        url: DUAL_URL,
        method: "GET",
        network: BASE,
        listing_network: BASE,
        paid_attempts_30d: 10,
      }),
      mockFeedRow({
        endpoint_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa2",
        url: DUAL_URL,
        method: "GET",
        network: CELO,
        listing_network: BASE,
        paid_attempts_30d: 20,
      }),
    ],
    async (get) => {
      const none = await get(`url=${encodeURIComponent(DUAL_URL)}`);
      assert.equal(none.status, 200);
      assert.equal((none.json.delivery as { paidAttempts30d: number }).paidAttempts30d, 10);
      assert.equal("network" in none.json, false);

      const base = await get(`url=${encodeURIComponent(DUAL_URL)}&network=base`);
      assert.equal(base.status, 200);
      assert.equal(base.json.network, BASE);
      assert.equal((base.json.delivery as { paidAttempts30d: number }).paidAttempts30d, 10);

      const celo = await get(`url=${encodeURIComponent(DUAL_URL)}&network=celo`);
      assert.equal(celo.status, 200);
      assert.equal(celo.json.network, CELO);
      assert.equal((celo.json.delivery as { paidAttempts30d: number }).paidAttempts30d, 20);
    },
  );
});

test("1網だけの URL に別網を聞くと delivery null、network は写る", async () => {
  await withSeededFeed(
    [
      mockFeedRow({
        endpoint_id: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbb1",
        url: BASE_ONLY_URL,
        method: "GET",
        network: BASE,
        paid_attempts_30d: 5,
      }),
    ],
    async (get) => {
      const miss = await get(`url=${encodeURIComponent(BASE_ONLY_URL)}&network=celo`);
      assert.equal(miss.status, 200);
      assert.equal(miss.json.network, CELO);
      assert.equal(miss.json.delivery, null);
    },
  );
});

test("GET は網Aのみ・POST は網Bのみ: B を聞くと POST の行", async () => {
  await withSeededFeed(
    [
      mockFeedRow({
        endpoint_id: "cccccccc-3333-4333-8333-ccccccccccc1",
        url: SPLIT_URL,
        method: "GET",
        network: BASE,
        paid_attempts_30d: 1,
      }),
      mockFeedRow({
        endpoint_id: "cccccccc-3333-4333-8333-ccccccccccc2",
        url: SPLIT_URL,
        method: "POST",
        network: CELO,
        paid_attempts_30d: 9,
      }),
    ],
    async (get) => {
      const hit = await get(`url=${encodeURIComponent(SPLIT_URL)}&network=celo`);
      assert.equal(hit.status, 200);
      assert.equal((hit.json.delivery as { paidAttempts30d: number }).paidAttempts30d, 9);
    },
  );
});

test("eip155:8453・BASE 大文字・foo と空は 400 invalid_network", async () => {
  await withSeededFeed(
    [
      mockFeedRow({
        endpoint_id: "dddddddd-4444-4444-8444-ddddddddddd1",
        url: DUAL_URL,
        method: "GET",
        network: BASE,
        paid_attempts_30d: 1,
      }),
    ],
    async (get) => {
      const caip = await get(`url=${encodeURIComponent(DUAL_URL)}&network=${encodeURIComponent(BASE)}`);
      const slug = await get(`url=${encodeURIComponent(DUAL_URL)}&network=BASE`);
      assert.equal(caip.status, 200);
      assert.equal(slug.status, 200);
      assert.equal(caip.text, slug.text);

      for (const bad of ["network=foo", "network=", "network=%20"]) {
        const q = `url=${encodeURIComponent(DUAL_URL)}&${bad}`;
        const res = await get(q);
        assert.equal(res.status, 400, bad);
        assert.equal(res.json.error, "invalid_network");
        assert.match(String(res.json.message), /Example: \?network=/);
      }
    },
  );
});

test("network 無しの答えは固定入力で byte 一致", async () => {
  await withSeededFeed(
    [
      mockFeedRow({
        endpoint_id: "eeeeeeee-5555-4555-8555-eeeeeeeeeee1",
        url: GOLDEN_NO_NETWORK_URL,
        method: "GET",
        network: BASE,
        listing_network: BASE,
        paid_attempts_30d: 7,
        delivered_30d: 3,
        settled_not_delivered_30d: 0,
        last_attempt_at_30d: "2026-11-18T00:00:00.000Z",
        last_delivered_at_30d: "2026-11-17T00:00:00.000Z",
      }),
    ],
    async (get) => {
      const a = await get(`url=${encodeURIComponent(GOLDEN_NO_NETWORK_URL)}`);
      const b = await get(`url=${encodeURIComponent(GOLDEN_NO_NETWORK_URL)}`);
      assert.equal(a.text, b.text);
      assert.equal("network" in a.json, false);
      assert.equal(
        a.text,
        '{"url":"https://golden-no-network-0102.example/api","delivery":{"paidAttempts30d":7,"delivered30d":3,"settledNotDelivered30d":0,"deliveryRateLowerBps30d":4384,"deliveryRateBand30d":"insufficient","lastAttemptAt30d":"2026-11-18T00:00:00.000Z","lastDeliveredAt30d":"2026-11-17T00:00:00.000Z","recordUrl":"https://vet402.com/observatory/e/eeeeeeee-5555-4555-8555-eeeeeeeeeee1","network":"eip155:8453"},"rules_version":"2026-11-30.1","rate_formula":"v1.1-wilson95","window_days":30,"as_of":"2026-11-25T12:00:00.000Z","disclaimer":"Scores are opinions; L0–L2 are measurement records. This is not credit assessment, KYC, sanctions screening, or certification."}',
      );
    },
  );
});

test("候補1行でも網が違えば strict は null", () => {
  const row = mockFeedRow({
    endpoint_id: "ffffffff-6666-4666-8666-fffffffffff1",
    url: BASE_ONLY_URL,
    method: "GET",
    network: BASE,
  });
  assert.equal(pickFeedRowStrictNetwork([row], CELO), null);
  assert.equal(pickFeedRowStrictNetwork([row], BASE)?.paid_attempts_30d, row.paid_attempts_30d);
});