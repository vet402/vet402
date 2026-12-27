// 用途の読み取りを本物の Postgres で確かめる。式の切り方が JS の判定と同じこと、部分一致の出品に枠を取られないこと。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-words pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const rowsOf = <T>(raw: unknown): T[] => (Array.isArray(raw) ? raw : ((raw as { rows?: T[] }).rows ?? [])) as T[];

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const client = (getDb() as unknown as { $client?: { end?: () => Promise<void> } } | null)?.$client;
    await client?.end?.();
  });

  test("Postgres reads each use expression the same way as JS", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { USE_TOPICS, pathRegexOfUse } = await import("@/lib/find/topics");
    const db = getDb()!;
    const keys = [
      "a.example/v1/ip", "a.example/v1/ship", "ip.example/v1/other", "a.example/ip-lookup", "a.example/v1/crypto/price",
      "a.example/v1/crypto/market/price", "a.example/V1/NEWS", "a.example/newsletter", "a.example/fx", "a.example/v1/fx_rate",
      "a.example/v1/effects", "a.example/v1/qr.png", "a.example/company/jobs", "a.example/v1/token-prices/x",
    ];
    let hits = 0;
    for (const use of Object.keys(USE_TOPICS)) {
      const re = pathRegexOfUse(use)!;
      for (const key of keys) {
        const [row] = rowsOf<{ hit: boolean }>(await db.execute(sql`SELECT ${key}::text ~* ${re}::text AS hit`));
        assert.equal(row!.hit, new RegExp(re, "i").test(key), `${use} ${key}`);
        if (row!.hit) hits++;
      }
    }
    assert.ok(hits >= 8, String(hits));
  });

  test("a use finds its listing behind 60 better-ranked listings that only contain the letters", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { canonicalUrl, resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { handleFind } = await import("@/lib/find/find-handler");
    const { readFindUntested } = await import("@/lib/mcp/reads");
    const { pathRegexOfUse } = await import("@/lib/find/topics");
    const { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } = await import("@/lib/find/rank");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases RESTART IDENTITY CASCADE`);

    const add = async (n: number, path: string, description: string, bought: number) => {
      const url = `https://s${n}.example${path}`;
      const c = canonicalUrl(url)!;
      const [row] = rowsOf<{ id: string }>(await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, description, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${`s${n}.example${path}`}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${"0x" + n.toString(16).padStart(40, "0")},
          '10000', ${description}, 'active', ${c.url}, ${resourceId("GET", c.url)}, ${endpointHash(c.url)}, now())
        RETURNING id::text AS id`));
      if (bought === 0) return;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        SELECT ${row!.id}::uuid, now() - (g || ' hours')::interval, 'settled', 'eip155:8453', 200, true,
          '0x' || lpad(((${n}::int * 1000) + g)::text, 64, '0'), '1000', '1000'
        FROM generate_series(1, ${bought}::int) AS g`);
    };
    for (let n = 1; n <= 60; n++) await add(n, "/v1/shipping", "Shipping description and recipient lookup", 9);
    await add(61, "/v1/ip", "IP address lookup", 3);
    await add(62, "/v2/ip", "IP address lookup", 0);
    await add(63, "/v2/ship", "Ship lookup by IP address", 0);

    const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=what%20is%20my%20ip%20address"), {
      findAlternatives: (like, limit, ctx) =>
        readFindAlternatives(db, like, {
          limit,
          minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
          windowDays: FIND_WINDOW_DAYS,
          ...ctx,
        }),
    });
    const body = await res.json();
    assert.deepEqual(body.query_terms, ["ip address"]);
    assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), ["https://s61.example/v1/ip"]);

    const untested = await readFindUntested(db, "%ip%", { pathRegex: pathRegexOfUse("ip address")! });
    assert.deepEqual(untested.map((u) => u.url), ["https://s62.example/v2/ip"]);
  });
}
