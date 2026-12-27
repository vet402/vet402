import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-words pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("news use reads PAY_WITH_POOL_SIZE rows so a 30th match is visible to find", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { PAY_WITH_POOL_SIZE } = await import("@/lib/find/pool");
    const { searchLikePattern } = await import("@/lib/observatory/reader");
    const { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } = await import("@/lib/find/rank");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases RESTART IDENTITY`);

    for (let i = 1; i <= 30; i++) {
      const url = `https://news-${i}.example/v1/news`;
      const c = canonicalUrl(url)!;
      const resourceKey = `news-${i}.example/v1/news`;
      const raw = await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, description, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${resourceKey}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${"0x" + i.toString(16).padStart(40, "0")},
          '10000', ${`News headlines ${i}`}, 'active', ${c.url}, ${resourceId("GET", c.url)}, ${endpointHash(c.url)}, now())
        RETURNING id::text AS id`);
      const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: { id: string }[] }).rows ?? [])) as {
        id: string;
      }[];
      const id = rows[0]!.id;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        SELECT ${id}::uuid, now() - (g || ' hours')::interval, 'settled', 'eip155:8453', 200, true,
          '0x' || lpad((g::text || ${String(i)}), 64, 'b'), '1000', '1000'
        FROM generate_series(1, 10) AS g`);
    }

    const like = searchLikePattern("news")!;
    const opts = {
      limit: PAY_WITH_POOL_SIZE,
      minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
      windowDays: FIND_WINDOW_DAYS,
    };
    const read = await readFindAlternatives(db, like, opts);
    assert.ok(read.listings.length >= 30);
    assert.ok(read.listings.some((r) => r.url.includes("news-30")));
  });
}