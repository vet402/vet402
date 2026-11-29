// measurementAge の DB 集計（active 母集団・L1 resource_key）。
// Run: TEST_DATABASE_URL=postgres://localhost/vt_wo18 \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/measurement-age.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("measurement-age (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("getMeasurementAge matches seeded L0 buckets and L1 keys", async () => {
    const { getMeasurementAge } = await import("@/lib/observatory/measurement-age");
    const { getCoverageShare } = await import("@/lib/observatory/reader");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rowsOf = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_catalog_snapshots, x402_delisting_events CASCADE`,
    );

    const ins = async (key: string, status: string) => {
      const r = rowsOf(
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, network, status, method, pay_to, price_amount, source)
          VALUES (${key}, ${"https://" + key}, 'eip155:8453', ${status}, 'GET', ${"0x" + "11".repeat(20)}, '1000', 'cdp_bazaar')
          RETURNING id::text AS id
        `),
      );
      return String(r[0].id);
    };

    const idFresh = await ins("fresh.example/a", "active");
    const idWeek = await ins("week.example/a", "active");
    const idNever = await ins("never.example/a", "active");
    const idDelisted = await ins("old.example/a", "delisted");
    await ins("retest.example/a", "active"); // seller_retest excluded

    await db.execute(sql`
      UPDATE x402_endpoints SET source = 'seller_retest_request' WHERE resource_key = 'retest.example/a'
    `);

    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict)
      VALUES
        (${idFresh}::uuid, now() - interval '2 hours', 'GET', 'pass'),
        (${idWeek}::uuid, now() - interval '3 days', 'GET', 'pass'),
        (${idDelisted}::uuid, now() - interval '1 day', 'GET', 'pass')
    `);

    const idL1a = idFresh;
    const idL1b = idWeek;
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, network, status, pay_to, amount_units, spent_units, attempted_at)
      VALUES
        (${idL1a}::uuid, 'eip155:8453', 'settled', ${"0x" + "22".repeat(20)}, '1000', '1000', now() - interval '5 days'),
        (${idL1b}::uuid, 'eip155:8453', 'settled', ${"0x" + "33".repeat(20)}, '1000', '1000', now() - interval '40 days')
    `);

    const coverage = await getCoverageShare();
    const age = await getMeasurementAge();

    assert.equal(age.l0.activeEndpoints, coverage.activeEndpoints, "same active denominator as coverage7d");
    assert.equal(age.l0.activeEndpoints, 3, "active excluding retest and delisted");
    assert.equal(age.l0.within24h, 1);
    assert.equal(age.l0.within7d, 1);
    assert.equal(age.l0.never, 1);
    assert.equal(age.l0.within24h + age.l0.within7d + age.l0.within30d + age.l0.older + age.l0.never, 3);

    assert.equal(age.l1.resourceKeysWithPurchase, 2);
    assert.equal(age.l1.purchasedWithin30d, 1);
    assert.ok(age.l1.p50Days !== null && age.l1.p50Days > 0);
    // 分位点は nearest-rank（percentileNearestRank と同じ）。補間なら p50 は 37 時間・22.5 日になる。
    assert.ok(age.l0.p50Hours !== null && Math.abs(age.l0.p50Hours - 2) < 0.2, `p50Hours ${age.l0.p50Hours}`);
    assert.ok(age.l0.p90Hours !== null && Math.abs(age.l0.p90Hours - 72) < 0.2, `p90Hours ${age.l0.p90Hours}`);
    assert.ok(Math.abs(age.l1.p50Days! - 5) < 0.05, `p50Days ${age.l1.p50Days}`);
    assert.ok(age.l1.p90Days !== null && Math.abs(age.l1.p90Days - 40) < 0.05, `p90Days ${age.l1.p90Days}`);
  });
}