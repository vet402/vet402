// syncSellerWellKnown: 別 source の active 行があるキーは新規に二重出品しない。
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vet402_manifest_1221 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-well-known-dedupe.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller well-known dedupe (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const payTo = "0x1111111111111111111111111111111111111111";
  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const accepts = JSON.stringify([
    { scheme: "exact", network: "eip155:8453", amount: "1000", asset: BASE_USDC, payTo },
  ]);
  const live402 = (url: string) =>
    new Response("{}", {
      status: 402,
      headers: {
        "payment-required": Buffer.from(
          JSON.stringify({
            x402Version: 2,
            resource: url,
            accepts: JSON.parse(accepts),
            extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
          }),
        ).toString("base64"),
      },
    });

  test("cdp_bazaar に 36 時間以内の active があるキーは seller_well_known を新規に作らない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const key = "dup.example/api";
    const url = "https://dup.example/api";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES (${key}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active', now())
    `);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["dup.example"],
      fetchImpl: async (u) => {
        if (u.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: url, method: "GET" }] }), { status: 200 });
        }
        return live402(url);
      },
    });

    const rows = (await db.execute(
      sql`SELECT source, status FROM x402_endpoints WHERE resource_key = ${key} ORDER BY source`,
    )) as unknown;
    const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { source: string; status: string }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]?.source, "cdp_bazaar");
  });

  test("36 時間より古い cdp_bazaar だけではブロックしない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const key = "stale.example/api";
    const url = "https://stale.example/api";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES (${key}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active', now() - interval '40 hours')
    `);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["stale.example"],
      fetchImpl: async (u) => {
        if (u.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: url, method: "GET" }] }), { status: 200 });
        }
        return live402(url);
      },
    });

    const hit = (await db.execute(
      sql`SELECT source FROM x402_endpoints WHERE resource_key = ${key} AND source = 'seller_well_known' AND status = 'active'`,
    )) as unknown;
    const row = ((Array.isArray(hit) ? hit : ((hit as { rows?: unknown[] }).rows ?? [])) as { source: string }[])[0];
    assert.equal(row?.source, "seller_well_known");
  });

  test("自分の seller_well_known 行が既にあるキーは更新する", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const key = "own.example/api";
    const url = "https://own.example/api";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES
        (${key}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active', now()),
        (${key}, ${url}, 'seller_well_known', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active', now())
    `);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["own.example"],
      fetchImpl: async (u) => {
        if (u.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: url, method: "GET" }] }), { status: 200 });
        }
        return live402(url);
      },
    });

    const row = (await db.execute(
      sql`SELECT price_amount FROM x402_endpoints WHERE resource_key = ${key} AND source = 'seller_well_known'`,
    )) as unknown;
    const price = ((Array.isArray(row) ? row : ((row as { rows?: unknown[] }).rows ?? [])) as { price_amount: string }[])[0]?.price_amount;
    assert.equal(price, "1000");
    const count = (await db.execute(
      sql`SELECT count(*)::int AS n FROM x402_endpoints WHERE resource_key = ${key} AND status = 'active'`,
    )) as unknown;
    const n = ((Array.isArray(count) ? count : ((count as { rows?: unknown[] }).rows ?? [])) as { n: number }[])[0]?.n;
    assert.equal(n, 2);
  });

  test("seller_retest_request だけのキーはブロックしない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const key = "retest.example/api";
    const url = "https://retest.example/api";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status)
      VALUES (${key}, ${url}, 'seller_retest_request', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active')
    `);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["retest.example"],
      fetchImpl: async (u) => {
        if (u.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: url, method: "GET" }] }), { status: 200 });
        }
        return live402(url);
      },
    });

    const hit = (await db.execute(
      sql`SELECT source FROM x402_endpoints WHERE resource_key = ${key} AND source = 'seller_well_known' AND status = 'active'`,
    )) as unknown;
    const row = ((Array.isArray(hit) ? hit : ((hit as { rows?: unknown[] }).rows ?? [])) as { source: string }[])[0];
    assert.equal(row?.source, "seller_well_known");
  });

  test("40時間前の cdp_bazaar と seller_well_known が並んでも L1 の候補は 1 件", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { syncSellerWellKnown } = await import("@/lib/observatory/seller-well-known");
    const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l0_probes, x402_endpoints, x402_catalog_snapshots, x402_delisting_events`);

    const key = "apix402data.com/api/gate402";
    const url = "https://apix402data.com/api/gate402";
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, raw_accepts, status, last_seen_at)
      VALUES (${key}, ${url}, 'cdp_bazaar', 'GET', 'eip155:8453', ${payTo}, '1000', ${BASE_USDC}, ${accepts}::jsonb, 'active', now() - interval '40 hours')
    `);

    await syncSellerWellKnown({
      today: "2026-12-21",
      hosts: ["apix402data.com"],
      fetchImpl: async (u) => {
        if (u.endsWith("/.well-known/x402")) {
          return new Response(JSON.stringify({ resources: [{ resource: url, method: "GET" }] }), { status: 200 });
        }
        return live402(url);
      },
    });

    const active = (await db.execute(
      sql`SELECT source FROM x402_endpoints WHERE resource_key = ${key} AND status = 'active' ORDER BY source`,
    )) as unknown;
    const sources = ((Array.isArray(active) ? active : ((active as { rows?: unknown[] }).rows ?? [])) as { source: string }[]).map(
      (r) => r.source,
    );
    assert.deepEqual(sources, ["cdp_bazaar", "seller_well_known"]);

    await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict) SELECT id, 'GET', 'pass' FROM x402_endpoints`);
    const raw = await db.execute(
      l1TargetsSqlBuilders({
        limit: 100,
        laneExclusions: [],
        firstPurchasesSelectable: true,
        censusFirstSelectable: true,
      }).targetsSql(false),
    );
    const candidates = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { source: string; resource_url: string }[];
    const ours = candidates.filter((r) => r.resource_url === url);
    assert.equal(ours.length, 1, "L1 の候補が 1 件でない");
    assert.equal(ours[0]?.source, "seller_well_known");
  });
}