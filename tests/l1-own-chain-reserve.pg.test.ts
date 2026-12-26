// own_chain の reserveSpend 池（通算・掲載ごと）と同時予約。設計 briefs/own-chain-buy.design.md 条件 1・4。
// Run: TEST_DATABASE_URL=postgres://localhost:5432/vouch_ownbuy \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-own-chain-reserve.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";
const AMOUNT = "10000";

if (!TEST_DB) {
  test("l1 own_chain reserve (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);

  test("own_chain reserveSpend pools", async (t) => {
    process.env.DATABASE_URL = TEST_DB;
    const { reserveSpendForTests } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const {
      OWN_CHAIN_BASE_NETWORK_WINDOW_DAYS,
      OWN_CHAIN_EMPTY_NETWORK_DAYS,
      OWN_CHAIN_LIFETIME_MAX_UNITS,
      OWN_CHAIN_SELECTION,
      OWN_CHAIN_SPEND_POOL_DAY,
      OWN_CHAIN_SPEND_POOL_TOTAL,
      ownChainListingPool,
    } = await import("@/lib/observatory/l1-own-chain");
    const { unprovenDailyCapUnits } = await import("@/lib/observatory/budget");
    const { getDb, __setDbForTests } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");

    const rows = (raw: unknown) =>
      (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    const ownArgs = (endpointId: string) => ({
      endpointId,
      payer: "0xtest",
      network: BASE,
      asset: BASE_USDC,
      payTo: "0x000000000000000000000000000000000001",
      amountUnits: AMOUNT,
      windowDays: 6,
      meta: { selection: OWN_CHAIN_SELECTION },
      dupNetworkWindowDays: OWN_CHAIN_BASE_NETWORK_WINDOW_DAYS,
      dupNetwork: BASE,
      dupEmptyNetworkDays: OWN_CHAIN_EMPTY_NETWORK_DAYS,
      ownChainLifetimeCapUnits: OWN_CHAIN_LIFETIME_MAX_UNITS,
    });

    async function seedEndpoint(url: string, payTo = "0x000000000000000000000000000000000001") {
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_l1_purchases, x402_l1_spend_pool_daily`,
      );
      const item = parseCatalogItem({
        resource: url,
        accepts: [{ amount: AMOUNT, asset: BASE_USDC, network: BASE, payTo }],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
        quality: { l30DaysTotalCalls: 10, l30DaysUniquePayers: 2 },
      });
      assert.ok(item);
      await syncCatalog({
        fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true },
        today: "2026-12-26",
      });
      await runL0ProbeBatch({
        limit: 5,
        concurrency: 1,
        fetchImpl: async () => new Response("ok", { status: 200 }),
      });
      return String(rows(await db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE resource_url = ${url}`))[0].id);
    }

    const poolTotal = async () => {
      const db = getDb()!;
      const r = rows(
        await db.execute(sql`
          SELECT spent_units::text AS s FROM x402_l1_spend_pool_daily
          WHERE day = ${OWN_CHAIN_SPEND_POOL_DAY}::date AND pool = ${OWN_CHAIN_SPEND_POOL_TOTAL}`),
      )[0];
      return r?.s ? BigInt(String(r.s).split(".")[0]) : 0n;
    };

    const installHoldTrigger = async () => {
      const db = getDb()!;
      await db.execute(sql`DROP TRIGGER IF EXISTS test_own_chain_hold ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_own_chain_hold_fn()`);
      await db.execute(sql.raw(`
        CREATE FUNCTION test_own_chain_hold_fn() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('test.own_chain_hold', true) = 'on'
             AND NEW.raw_response_meta->>'selection' = 'own_chain' THEN
            PERFORM pg_sleep(2);
          END IF;
          RETURN NEW;
        END $$`));
      await db.execute(sql`
        CREATE TRIGGER test_own_chain_hold BEFORE INSERT ON x402_l1_purchases
        FOR EACH ROW EXECUTE FUNCTION test_own_chain_hold_fn()`);
    };
    const dropHoldTrigger = async () => {
      const db = getDb();
      if (!db) return;
      await db.execute(sql`DROP TRIGGER IF EXISTS test_own_chain_hold ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_own_chain_hold_fn()`);
    };

    t.after(async () => {
      __setDbForTests(null);
      await dropHoldTrigger();
    });

    await t.test("同じ掲載を2接続で同時に予約 → 1件だけ", async () => {
      const clientA = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      const clientB = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      try {
        __setDbForTests(drizzle(clientA, { schema }));
        const epId = await seedEndpoint("https://reserve-same.example/x");
        await installHoldTrigger();
        await getDb()!.execute(sql.raw(`SET test.own_chain_hold = 'on'`));

        const dbA = drizzle(clientA, { schema });
        const dbB = drizzle(clientB, { schema });
        const args = ownArgs(epId);
        const pA = reserveSpendForTests({ db: dbA as never, ...args });
        const pB = reserveSpendForTests({ db: dbB as never, ...args });
        const [a, b] = await Promise.all([pA, pB]);
        const oks = [a, b].filter((r) => r.ok);
        assert.equal(oks.length, 1, JSON.stringify([a, b]));
        const db = getDb()!;
        const n = Number(
          rows(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases WHERE endpoint_id = ${epId}::uuid`))[0].n,
        );
        assert.equal(n, 1);
        // 買わなかった側は通算を減らさない（1 件ぶんだけ数える）。
        const total = rows(
          await db.execute(sql`SELECT spent_units::text AS s FROM x402_l1_spend_pool_daily WHERE pool = ${OWN_CHAIN_SPEND_POOL_TOTAL}`),
        )[0].s;
        assert.equal(total, AMOUNT);
      } finally {
        await clientA.end({ timeout: 5 });
        await clientB.end({ timeout: 5 });
      }
    });

    await t.test("別掲載2件・通算残り1件分 → 1件だけ", async () => {
      const clientA = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      const clientB = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      try {
        __setDbForTests(drizzle(clientA, { schema }));
        const epA = await seedEndpoint("https://reserve-a.example/x");
        const db = getDb()!;
        const itemB = parseCatalogItem({
          resource: "https://reserve-b.example/x",
          accepts: [
            {
              amount: AMOUNT,
              asset: BASE_USDC,
              network: BASE,
              payTo: "0x000000000000000000000000000000000002",
            },
          ],
          extensions: { bazaar: { info: { input: { method: "GET" } } } },
          quality: { l30DaysTotalCalls: 10, l30DaysUniquePayers: 2 },
        });
        assert.ok(itemB);
        await syncCatalog({
          fetchResult: { items: [itemB], totalCount: 1, fetchedCount: 1, complete: true },
          today: "2026-12-26",
        });
        await runL0ProbeBatch({
          limit: 5,
          concurrency: 1,
          fetchImpl: async () => new Response("ok", { status: 200 }),
        });
        const epB = String(
          rows(await db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE resource_url = 'https://reserve-b.example/x'`))[0]
            .id,
        );
        const prefill = OWN_CHAIN_LIFETIME_MAX_UNITS - BigInt(AMOUNT);
        await db.execute(sql`
          INSERT INTO x402_l1_spend_pool_daily (day, pool, spent_units)
          VALUES (${OWN_CHAIN_SPEND_POOL_DAY}::date, ${OWN_CHAIN_SPEND_POOL_TOTAL}, ${String(prefill)})`);
        await installHoldTrigger();
        await db.execute(sql.raw(`SET test.own_chain_hold = 'on'`));

        const dbA = drizzle(clientA, { schema });
        const dbB = drizzle(clientB, { schema });
        const [a, b] = await Promise.all([
          reserveSpendForTests({ db: dbA as never, ...ownArgs(epA) }),
          reserveSpendForTests({ db: dbB as never, ...ownArgs(epB), payTo: "0x000000000000000000000000000000000002" }),
        ]);
        assert.equal([a, b].filter((r) => r.ok).length, 1, JSON.stringify([a, b]));
        assert.equal(await poolTotal(), OWN_CHAIN_LIFETIME_MAX_UNITS);
        const listingRows = rows(
          await db.execute(sql`SELECT pool FROM x402_l1_spend_pool_daily WHERE pool LIKE 'own_chain:%'`),
        );
        assert.equal(listingRows.length, 1, "負けた側の掲載の行は残らない");
      } finally {
        await clientA.end({ timeout: 5 });
        await clientB.end({ timeout: 5 });
      }
    });

    // 負けた側は共有の枠（over_dime / unproven）も増やさない。両方の文が枠を取りに行く額と売り手で確かめる。
    for (const c of [
      { name: "掲載 0.15・実績あり", amount: "150000", proven: true, pool: "over_dime" },
      { name: "掲載 0.01・実績なし", amount: "10000", proven: false, pool: "unproven" },
    ]) {
      await t.test(`同じ掲載を2接続で同時に予約・${c.name} → 数の行は1件ぶん`, async () => {
        const clientA = postgres(TEST_DB, { max: 1, onnotice: () => {} });
        const clientB = postgres(TEST_DB, { max: 1, onnotice: () => {} });
        try {
          __setDbForTests(drizzle(clientA, { schema }));
          const db = getDb()!;
          const epId = await seedEndpoint("https://reserve-shared.example/x");
          if (c.proven) {
            for (const daysAgo of [60, 50, 40]) await insertPurchase(epId, { daysAgo, network: BASE });
          }
          await installHoldTrigger();
          await db.execute(sql.raw(`SET test.own_chain_hold = 'on'`));
          const args = { ...ownArgs(epId), amountUnits: c.amount };
          const both = await Promise.all([
            reserveSpendForTests({ db: drizzle(clientA, { schema }) as never, ...args }),
            reserveSpendForTests({ db: drizzle(clientB, { schema }) as never, ...args }),
          ]);
          assert.equal(both.filter((r) => r.ok).length, 1, JSON.stringify(both));
          const pools = rows(await db.execute(sql`SELECT pool, spent_units::text AS s FROM x402_l1_spend_pool_daily ORDER BY pool`));
          assert.deepEqual(
            pools.map((r) => [r.pool, r.s]).sort(),
            [
              [c.pool, c.amount],
              [OWN_CHAIN_SPEND_POOL_TOTAL, c.amount],
              [ownChainListingPool(epId), c.amount],
            ].sort(),
          );
        } finally {
          await clientA.end({ timeout: 5 });
          await clientB.end({ timeout: 5 });
        }
      });
    }

    async function insertPurchase(
      epId: string,
      opts: { daysAgo: number; network: string; status?: string },
    ) {
      const db = getDb()!;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, attempted_at)
        SELECT ${epId}::uuid, ${opts.status ?? "settled"}, 'seed', ${opts.network}, ${BASE_USDC}, pay_to, ${AMOUNT}, ${AMOUNT},
               200, true, now() - make_interval(days => ${opts.daysAgo})
        FROM x402_endpoints WHERE id = ${epId}::uuid`);
    }

    await t.test("dup: Base 1 日前 eip155:8453 → already_purchased", async () => {
      __setDbForTests(drizzle(postgres(TEST_DB, { max: 2, onnotice: () => {} }), { schema }));
      const epId = await seedEndpoint("https://reserve-dup-caip.example/x");
      await insertPurchase(epId, { daysAgo: 1, network: BASE });
      const db = getDb()!;
      const r = await reserveSpendForTests({ db, ...ownArgs(epId) });
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "already_purchased");
    });

    await t.test("dup: Base 1 日前 network base 表記 → already_purchased", async () => {
      __setDbForTests(drizzle(postgres(TEST_DB, { max: 2, onnotice: () => {} }), { schema }));
      const epId = await seedEndpoint("https://reserve-dup-slug.example/x");
      await insertPurchase(epId, { daysAgo: 1, network: "base" });
      const db = getDb()!;
      const r = await reserveSpendForTests({ db, ...ownArgs(epId) });
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "already_purchased");
    });

    await t.test("dup: Base 31 日前なら予約できる", async () => {
      __setDbForTests(drizzle(postgres(TEST_DB, { max: 2, onnotice: () => {} }), { schema }));
      const epId = await seedEndpoint("https://reserve-dup-old.example/x");
      await insertPurchase(epId, { daysAgo: 31, network: BASE });
      const db = getDb()!;
      const r = await reserveSpendForTests({ db, ...ownArgs(epId) });
      assert.equal(r.ok, true);
    });

    await t.test("unproven の枠で断られた予約は own_chain 池を増やさない", async () => {
      __setDbForTests(drizzle(postgres(TEST_DB, { max: 2, onnotice: () => {} }), { schema }));
      const epId = await seedEndpoint("https://reserve-unproven.example/x");
      const db = getDb()!;
      const cap = String(unprovenDailyCapUnits());
      await db.execute(sql`
        INSERT INTO x402_l1_spend_pool_daily (day, pool, spent_units)
        VALUES ((now() AT TIME ZONE 'utc')::date, 'unproven', ${cap})`);
      const before = await poolTotal();
      const listingBefore = rows(
        await db.execute(sql`
          SELECT spent_units::text AS s FROM x402_l1_spend_pool_daily
          WHERE day = ${OWN_CHAIN_SPEND_POOL_DAY}::date AND pool = ${ownChainListingPool(epId)}`),
      );
      const r = await reserveSpendForTests({ db, ...ownArgs(epId) });
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "unproven_cap");
      assert.equal(await poolTotal(), before);
      assert.equal(listingBefore.length, 0);
    });
  });
}