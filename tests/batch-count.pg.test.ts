// POST /api/v1/check/batch の batch_count と公開月次の batch_calls。
// Run: TEST_DATABASE_URL=postgres://localhost/vouch_batch npx tsx --test --test-force-exit --test-concurrency=1 tests/batch-count.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

function rowsOf<T>(raw: unknown): T[] {
  return [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
}

if (!TEST_DB) {
  test("batch count (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "batch-count-pepper";
  process.env.PROXY_HEADER_SOURCE = "generic";

  async function applyBaseSql() {
    for (const file of [
      "2026-10-26-decision-usage-chain.sql",
      "2026-12-24-hook-usage-daily.sql",
      "2026-12-29-batch-usage-count.sql",
    ]) {
      execFileSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    }
  }

  function batchDeps() {
    const NOW = "2026-12-29T12:00:00.000Z";
    const OBS = "00000000-0000-0000-0000-0000000000b1";
    return {
      now: () => new Date(NOW),
      resolve: async (q: string) => ({
        resource: { observatory_id: OBS, canonical_url: q, method: "GET" },
        endpoints: [],
      }),
      decide: async () => ({
        recommendation: "ALLOW",
        reason_codes: ["l0_pass", "l1_delivered", "l2_conform"],
        reasons: [],
        facts: {
          l0: { status: "pass" },
          l1: { n_attempts: 2, n_delivered: 1, n_settled: 1, last_attempt_at: null },
          l2: { status: "conform" },
          payees: [],
        },
        verified_terms: {
          purchase_id: "eip155:42220:0xabc",
          pay_to: "0x" + "11".repeat(20),
          asset: "0x" + "ce".repeat(20),
          amount: "1000",
          decimals: 6,
          network: "eip155:42220",
          scheme: "exact",
          protocol: "x402",
          verified_at: NOW,
        },
        verified_pay_to_by_network: [
          { network: "eip155:42220", pay_to: "0x" + "11".repeat(20), purchase_id: "eip155:42220:0xabc", verified_at: NOW },
        ],
        scoredAt: NOW,
        freshness: { l0: null, l1: null, l2: null },
        spending_halted: false,
        evidence_age: {
          last_delivered_at: NOW,
          days_since_last_delivery: 1,
          last_paid_test_at: NOW,
          tier: "fresh",
          max_recommendation: "ALLOW",
          waived_by_caller: false,
          fresh_within_days: 7,
          stale_after_days: 30,
          text: "…",
        },
        rules_version: "test",
        record_url: `https://vet402.com/observatory/e/${OBS}`,
      }),
      l1Purchases: async () => [],
      sellerPage: {},
      hostExtras: async () => ({}),
    };
  }

  test("batch_count stays 0 on decision count and hook columns; two Celo verdicts plus invalid item", async (t) => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    t.after(() => {
      setAfterResponseSchedulerForTest(null);
      __setCheckSellerCacheForTests(null);
    });
    __setCheckSellerCacheForTests(null);
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };
    const URL1 = "https://batch-count-a.example/api";
    const URL2 = "https://batch-count-b.example/api";
    await db.execute(sql`TRUNCATE decision_usage_daily, hook_usage_daily`);
    const key = await createApiKey({ name: "batch-count-celo2" });
    const deps = batchDeps() as never;
    const res = await handleCheckBatch(
      new NextRequest("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ url: URL1 }, { url: URL2 }, { url: "not-https" }] }),
      }),
      { apiKeyId: key.id, plan: "pro", ownerId: "99999999-9999-4999-8999-999999999999" },
      deps,
    );
    assert.equal(res.status, 200);
    await drain();
    const usage = rowsOf<{ count: number; batch_count: number }>(
      await db.execute(
        sql`SELECT count::int, batch_count::int FROM decision_usage_daily WHERE api_key_id = ${key.id}::uuid AND chain = 'eip155:42220'`,
      ),
    );
    assert.equal(usage[0]?.count ?? 0, 0);
    assert.equal(usage[0]?.batch_count, 2);
    const hooks = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM hook_usage_daily`));
    assert.equal(hooks[0]?.n ?? 0, 0);
  });

  test("same URL three times increments batch_count by one", async () => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    __setCheckSellerCacheForTests(null);
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };
    const URL = "https://batch-dedupe.example/api";
    await db.execute(sql`TRUNCATE decision_usage_daily`);
    const key = await createApiKey({ name: "batch-dedupe" });
    const deps = batchDeps() as never;
    const res = await handleCheckBatch(
      new NextRequest("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ url: URL }, { url: URL }, { url: URL }] }),
      }),
      { apiKeyId: key.id, plan: "pro", ownerId: "88888888-8888-4888-8888-888888888888" },
      deps,
    );
    assert.equal(res.status, 200);
    await drain();
    const n = rowsOf<{ batch_count: number }>(
      await db.execute(
        sql`SELECT batch_count::int FROM decision_usage_daily WHERE api_key_id = ${key.id}::uuid AND chain = 'eip155:42220'`,
      ),
    )[0]?.batch_count;
    assert.equal(n, 1);
  });

  test("write failure leaves batch_count unchanged and does not throw", async (t) => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { __setDbForTests } = await import("@/lib/db/client");
    const { recordBatchDecisionUsage } = await import("@/lib/api/decision-usage");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const realDb = getDb()!;
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    t.after(() => {
      __setDbForTests(null);
      setAfterResponseSchedulerForTest(null);
    });
    // failAt 1: the read of the columns fails. failAt 2: the columns are read and the INSERT fails.
    for (const failAt of [1, 2]) {
      let calls = 0;
      __setDbForTests({
        execute: async () => {
          calls += 1;
          if (calls < failAt) return [{ hook_daily: false, hook_calls: false, batch_count: true, batch_calls: false }];
          throw new Error("batch write down");
        },
      } as never);
      recordBatchDecisionUsage("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", new Map([["eip155:42220", 2]]));
      while (pending.length) await pending.shift()!();
      assert.equal(calls, failAt);
    }
    const { sql } = await import("drizzle-orm");
    const n = rowsOf<{ n: number }>(
      await realDb.execute(
        sql`SELECT count(*)::int AS n FROM decision_usage_daily WHERE api_key_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid`,
      ),
    )[0]?.n;
    assert.equal(n ?? 0, 0);
  });

  test("without batch_count column batch route still returns 200", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`ALTER TABLE decision_usage_daily DROP COLUMN IF EXISTS batch_count`);
    t.after(async () => {
      execFileSync(
        "psql",
        [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-29-batch-usage-count.sql")],
        { stdio: "pipe" },
      );
    });
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const deps = {
      now: () => new Date("2026-12-29T12:00:00.000Z"),
      resolve: async () => ({
        resource: { observatory_id: "obs2", canonical_url: "https://y.example/", method: "GET" },
        endpoints: [],
      }),
      decide: async () => ({
        recommendation: "ALLOW",
        reason_codes: ["l0_pass"],
        facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
        scoredAt: "2026-12-29T12:00:00.000Z",
        verified_terms: { network: "eip155:42220" },
        rules_version: "t",
      }),
      l1Purchases: async () => [],
      sellerPage: {},
      hostExtras: async () => ({}),
    } as never;
    const res = await handleCheckBatch(
      new NextRequest("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items: [{ url: "https://y.example/" }] }),
      }),
      { apiKeyId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", plan: "pro", ownerId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
      deps,
    );
    assert.equal(res.status, 200);
    while (pending.length) await pending.shift()!();
  });

  test("monthly publish includes batch_calls and batch-only owners", async () => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { loadMonthlyDecisionUsage, parseMonthlyUsageQuery } = await import("@/lib/api/decision-usage");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE decision_usage_daily, decision_usage_monthly_published`);
    const owners = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ];
    const keyIds = [
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000002",
      "10000000-0000-4000-8000-000000000003",
    ];
    for (let i = 0; i < 3; i++) {
      const owner = owners[i]!;
      const keyId = keyIds[i]!;
      await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
      await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
      await db.insert(accounts).values({ id: owner, email: `batch-only-${i}@example.com`, plan: "free" });
      await db.insert(apiKeys).values({
        id: keyId,
        userId: owner,
        keyHash: `batch-only-${i}`,
        plan: "free",
        ownerRelation: "external",
      });
      await db.execute(
        sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, batch_count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 0, 1)`,
      );
    }
    const parsed = parseMonthlyUsageQuery("eip155:42220", "2026-10");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const data = await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    const external = data.relations.find((r) => r.owner_relation === "external");
    assert.deepEqual(external, {
      owner_relation: "external",
      owners: 3,
      calls: 0,
      hook_calls: 0,
      batch_calls: 3,
    });
    await db.execute(sql`DELETE FROM decision_usage_daily WHERE batch_count > 0`);
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, batch_count) VALUES ('2026-10-06'::date, ${keyIds[0]!}::uuid, 'eip155:42220', 0, 1)`,
    );
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, batch_count) VALUES ('2026-10-06'::date, ${keyIds[1]!}::uuid, 'eip155:42220', 0, 1)`,
    );
    await db.execute(sql`TRUNCATE decision_usage_monthly_published`);
    const small = await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    assert.deepEqual(small.relations.find((r) => r.owner_relation === "external"), {
      owner_relation: "external",
      owners: "<3",
    });
  });

  test("a key that only used the batch check is not counted as a decision caller elsewhere", async () => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { readStatsInputsFromDb } = await import("@/lib/stats/public-stats");
    const { readWeeklyCallers } = await import("@/lib/api/client-usage-public");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const now = new Date("2026-12-30T12:00:00.000Z");
    await db.execute(sql`TRUNCATE decision_usage_daily`);
    const add = (day: string, key: string, count: number, batch: number) =>
      db.execute(
        sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, batch_count) VALUES (${day}::date, ${key}::uuid, 'eip155:42220', ${count}, ${batch})`,
      );
    const read = async () => {
      const s = await readStatsInputsFromDb(db as never, now);
      return JSON.stringify([s, await readWeeklyCallers(db as never, "2026-12-01")]);
    };
    await add("2026-12-29", "20000000-0000-4000-8000-000000000001", 5, 0);
    const before = await read();
    assert.match(before, /20000000-0000-4000-8000-000000000001/);
    // An earlier day, the same week and another key: none of them may move a figure.
    await add("2026-12-20", "20000000-0000-4000-8000-000000000002", 0, 7);
    await add("2026-12-29", "20000000-0000-4000-8000-000000000003", 0, 7);
    assert.equal(await read(), before);
  });

  test("account deletion keeps batch_count on rekeyed decision_usage_daily row", async () => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const owner = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const keyId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    await db.execute(sql`TRUNCATE decision_usage_daily`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(accounts).values({ id: owner, email: "batch-del@example.com", plan: "free" });
    await db.insert(apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "batch-del-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count, batch_count) VALUES ('2026-12-29'::date, ${keyId}::uuid, 'eip155:42220', 0, 4)`,
    );
    const del = await deleteAccountForOwner(owner);
    assert.equal(del.status, "deleted");
    const row = rowsOf<{ batch_count: number; relation_snapshot: string }>(
      await db.execute(sql`SELECT batch_count::int, relation_snapshot FROM decision_usage_daily WHERE chain = 'eip155:42220'`),
    )[0];
    assert.equal(row?.batch_count, 4);
    assert.equal(row?.relation_snapshot, "external");
  });

  test("frozen month rows are not rewritten when batch arrives later", async () => {
    await applyBaseSql();
    const { getDb } = await import("@/lib/db/client");
    const { loadMonthlyDecisionUsage, parseMonthlyUsageQuery } = await import("@/lib/api/decision-usage");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE decision_usage_monthly_published`);
    await db.execute(
      sql`INSERT INTO decision_usage_monthly_published (month, chain, relation, owners, calls, hook_calls, batch_calls)
          VALUES ('2026-09-01'::date, 'eip155:42220', 'external', 4, 10, 0, 0)`,
    );
    const parsed = parseMonthlyUsageQuery("eip155:42220", "2026-09");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const data = await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    assert.deepEqual(data.relations.find((r) => r.owner_relation === "external"), {
      owner_relation: "external",
      owners: 4,
      calls: 10,
      hook_calls: 0,
      batch_calls: 0,
    });
  });
}