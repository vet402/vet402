// createdb -T vouch_test cur_disc && env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/cur_disc ./node_modules/.bin/tsx --test --test-concurrency=1 --test-force-exit tests/discovery-api.pg.test.ts
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { GET } from "@/app/discovery/resources/route";
import { GET as SEARCH } from "@/app/discovery/search/route";
import { DELIVERY_FEED_RATE_PER_MIN } from "@/lib/delivery/sellers-feed";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("discovery resources route (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  beforeEach(async () => {
    const { getDb } = await import("@/lib/db/client");
    await getDb()!.execute(sql`TRUNCATE ip_rate_limits`); // 前の試験と前の実行の分を数えない
  });

  test("GET /discovery/resources returns DiscoveryResourcesResponse on template DB", async () => {
    const req = new NextRequest("http://localhost/discovery/resources?limit=5&offset=0");
    const res = await GET(req);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(typeof body.x402Version, "number");
    assert.ok(Array.isArray(body.items));
    assert.equal(typeof body.pagination.total, "number");
    assert.equal(body.pagination.limit, 5);
    assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
  });

  test("80% gate and withdrawn listing: only fully eligible seller is listed with purchase counts", async () => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { resetDeliveryFeedCacheForTest } = await import("@/lib/delivery/sellers-feed-cache");
    const { resetDiscoveryResourcesCacheForTest } = await import("@/lib/discovery-api/resources-column-cache");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, ip_rate_limits`);
    resetDeliveryFeedCacheForTest();
    resetDiscoveryResourcesCacheForTest();

    const mk = async (key: string, status: "active" | "inactive") => {
      const url = `https://${key}.disc-elig.test/v1/x`;
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: key,
          resourceUrl: url,
          canonicalUrl: url,
          source: "cdp_bazaar",
          method: "GET",
          network: "eip155:8453",
          payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          priceAmount: "1000",
          priceAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          status,
          lastSeenAt: new Date(),
          rawAccepts: [
            {
              scheme: "exact",
              network: "eip155:8453",
              amount: "1000",
              asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
          ],
        })
        .returning();
      return ep.id as string;
    };

    const fullId = await mk("full-rate", "active");
    const halfId = await mk("half-rate", "active");
    const withdrawnId = await mk("withdrawn", "inactive");

    const purchase = async (endpointId: string, delivered: boolean, n: number) => {
      for (let i = 0; i < n; i++) {
        await db.insert(schema.x402L1Purchases).values({
          endpointId,
          attemptedAt: new Date(),
          status: "settled",
          network: "eip155:8453",
          httpStatusPaid: delivered ? 200 : 400,
          payloadNonEmpty: delivered,
          spentUnits: "1000",
          amountUnits: "1000",
        });
      }
    };

    await purchase(fullId, true, 10);
    await purchase(halfId, true, 5);
    await purchase(halfId, false, 5);
    await purchase(withdrawnId, true, 10);

    const req = new NextRequest("http://localhost/discovery/resources?limit=100&offset=0");
    const res = await GET(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items.length, 1);
    const vet = body.items[0]?.extensions?.vet402;
    assert.ok(vet);
    assert.equal(vet.delivered_30d, 10);
    assert.equal(vet.paid_attempts_30d, 10);
    assert.equal(body.items[0]?.resource, "https://full-rate.disc-elig.test/v1/x");
  });

  test("GET /discovery/resources without fresh precomputed verdicts clamps limit=1000 to 100 and never caches the answer", async () => {
    const res = await GET(new NextRequest("http://localhost/discovery/resources?limit=1000&pay_network=nope"));
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.pagination.limit, 100);
    assert.match(JSON.stringify(body.ignored_query), /"pay_network"/);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  test("GET /discovery/search answers through its real route, with and without a chain", async () => {
    for (const q of ["query=weather", "query=weather&network=eip155:8453"]) {
      const res = await SEARCH(new NextRequest(`http://localhost/discovery/search?${q}`));
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.ok(Array.isArray(body.resources));
      assert.equal(body.pagination.cursor, null);
    }
    const bad = await SEARCH(new NextRequest("http://localhost/discovery/search?query=weather&network=nope"));
    assert.equal(bad.status, 400);
  });

  test("GET /discovery/resources answers 429 only after the per-minute limit", async () => {
    const get = () => GET(new NextRequest("http://localhost/discovery/resources?limit=1"));
    const minuteNow = () => Math.floor(Date.now() / 60_000);
    const burst = async () => {
      const minute = minuteNow();
      for (let i = 0; i < DELIVERY_FEED_RATE_PER_MIN; i++) assert.equal((await get()).status, 200, `request ${i + 1}`);
      return { res: await get(), sameMinute: minute === minuteNow() };
    };
    let got = await burst();
    if (!got.sameMinute) {
      // 分をまたぐと数え直しになる。その回は捨てて、次の分の頭からもう一度測る。
      await new Promise((r) => setTimeout(r, 60_200 - (Date.now() % 60_000)));
      got = await burst();
    }
    assert.ok(got.sameMinute);
    const res = got.res;
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error, "rate_limited");
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
}
