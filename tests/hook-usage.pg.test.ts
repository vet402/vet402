// 鍵つき presign の hook_usage_daily。decision_usage_daily と api_usage は触らない。
// Run: TEST_DATABASE_URL=postgresql://localhost/hook_usage_t1 npx tsx --test --test-force-exit --test-concurrency=1 tests/hook-usage.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps, WITH_VERDICT_URL } from "./helpers/keyless-verdict-deps";

const TEST_DB = process.env.TEST_DATABASE_URL;

const PRESIGN_CHALLENGE = {
  x402Version: 2,
  resource: { url: WITH_VERDICT_URL, method: "GET" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1",
    },
  ],
};

function defaultPresignBody(): string {
  return JSON.stringify({ challenge: PRESIGN_CHALLENGE });
}

const PRESIGN_TEST_NOW = new Date("2026-12-24T00:00:00.000Z");

function presignMcpDeps(opts: { recommendation?: "ALLOW" | "WARN" | "BLOCK" } = {}) {
  const inner = keylessVerdictDeps(opts) as {
    now: () => Date;
    decide: (req?: unknown) => Promise<Record<string, unknown>>;
    resolve: (q: string) => Promise<unknown>;
    l1Purchases: () => Promise<unknown[]>;
    sellerPage: object;
    hostExtras: () => Promise<object>;
  };
  return {
    ...inner,
    now: () => PRESIGN_TEST_NOW,
    decide: async (req?: unknown) => {
      const decision = await inner.decide(req);
      return { ...decision, scoredAt: PRESIGN_TEST_NOW.toISOString() };
    },
  } as never;
}

if (!TEST_DB) {
  test("hook usage (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  const presignBody = (recommendation: string | null = "ALLOW") =>
    JSON.stringify({ recommendation, not_in_catalog: false, reason_codes: recommendation ? ["l0_pass"] : [] });

  let ipSeq = 0;
  type PresignOpts = {
    auth?: string;
    recommendation?: string | null;
    selectedNetwork?: string;
    queryNetwork?: string;
    body?: string;
  };

  async function presignViaRoute(opts: PresignOpts = {}) {
    const {
      auth,
      recommendation = "ALLOW",
      selectedNetwork,
      queryNetwork,
      body = defaultPresignBody(),
    } = opts;
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    if (recommendation === null) {
      const nullDeps = presignMcpDeps() as {
        decide: (req?: unknown) => Promise<Record<string, unknown>>;
        [key: string]: unknown;
      };
      setMcpDepsForTest({
        ...nullDeps,
        decide: async (req?: unknown) => ({
          ...(await nullDeps.decide(req)),
          recommendation: null,
        }),
      } as never);
    } else {
      setMcpDepsForTest(
        presignMcpDeps(
          recommendation === "ALLOW" || recommendation === "WARN" || recommendation === "BLOCK"
            ? { recommendation }
            : {},
        ),
      );
    }
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    const q =
      queryNetwork === undefined
        ? ""
        : `?network=${encodeURIComponent(queryNetwork)}`;
    const reqBody =
      selectedNetwork === undefined
        ? body
        : JSON.stringify({ ...JSON.parse(body), selected_network: selectedNetwork });
    const req = new NextRequest(`https://vet402.com/api/v1/check/presign${q}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${++ipSeq}`,
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      },
      body: reqBody,
    });
    try {
      const res = await handleKeylessCheckRoute(req, "rest:presign", (r, deps) => handlePresign(r, deps));
      const text = await res.text();
      while (pending.length) await pending.shift()!();
      return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, url: req.url, headers: req.headers };
    } finally {
      setAfterResponseSchedulerForTest(null);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    }
  }

  const rowsOf = <T,>(raw: unknown): T[] => {
    if (Array.isArray(raw)) return raw as T[];
    const rows = (raw as { rows?: unknown[] })?.rows;
    return Array.isArray(rows) ? (rows as T[]) : [];
  };

  test("keyless presign increments client_usage_daily_network when check exposes network", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE client_usage_daily, client_usage_daily_network, ip_rate_limits`);
    const req = new NextRequest("https://vet402.com/api/v1/check/presign", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${++ipSeq}`,
      },
      body: "{}",
    });
    const res = await handleKeylessCheckRoute(req, "rest:presign", async (_r, deps) => {
      deps.captureUsageNetwork?.("eip155:42220");
      return new Response(presignBody(), { status: 200, headers: { "content-type": "application/json" } });
    });
    assert.equal(res.status, 200);
    // 利用の記録は応答の後に書かれるので、行が入るまで待つ（最大 5 秒）。
    const readNet = async () =>
      rowsOf<{ network: string; route: string; count: number }>(
        await db.execute(
          sql`SELECT network, route, count::int AS count FROM client_usage_daily_network WHERE route = 'rest:presign'`,
        ),
      );
    let net = await readNet();
    for (let i = 0; i < 100 && net.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      net = await readNet();
    }
    assert.equal(net.length, 1);
    assert.equal(net[0]?.network, "eip155:42220");
    assert.equal(net[0]?.count, 1);
    await new Promise((r) => setTimeout(r, 100));
    net = await readNet();
    assert.equal(net.length, 1);
    assert.equal(net[0]?.count, 1);
    console.log(`#1c keyless network count=${net[0]?.count}`);
  });

  test("keyed presign responds before slow key lookup and records hook afterward", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { handleKeylessCheckRoute, setResolveApiKeyAttemptOverrideForTest } = await import(
      "@/lib/api/keyless-check-route",
    );
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const gate = await import("@/lib/keyless-daily/gate");
    const db = getDb()!;
    execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")], {
      stdio: "pipe",
    });
    await db.execute(sql`TRUNCATE hook_usage_daily, ip_rate_limits`);
    const { key } = await createApiKey({ plan: "free", name: "slow-key" });
    const presignOnce = async () => {
      const pending: Array<() => Promise<void>> = [];
      setAfterResponseSchedulerForTest((task) => pending.push(task));
      const req = new NextRequest("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${++ipSeq}`,
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({ challenge: PRESIGN_CHALLENGE, selected_network: "eip155:42220" }),
      });
      const started = performance.now();
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      setMcpDepsForTest(presignMcpDeps());
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      let res: Response;
      try {
        res = await handleKeylessCheckRoute(req, "rest:presign", (r, deps) => handlePresign(r, deps));
      } finally {
        setMcpDepsForTest(null);
        __setCheckSellerCacheForTests(null);
      }
      const waitedMs = performance.now() - started;
      await res.text();
      while (pending.length) await pending.shift()!();
      setAfterResponseSchedulerForTest(null);
      return { status: res.status, waitedMs };
    };
    const realResolve = gate.resolveApiKeyAttempt;
    setResolveApiKeyAttemptOverrideForTest(async (request) => {
      await new Promise((r) => setTimeout(r, 3000));
      return realResolve(request);
    });
    try {
      const { status, waitedMs } = await presignOnce();
      assert.equal(status, 200);
      assert.ok(waitedMs < 2000, `response waited ${waitedMs}ms`);
      const hookRows = rowsOf<{ count: number }>(
        await db.execute(sql`SELECT count::int AS count FROM hook_usage_daily WHERE chain = 'eip155:42220'`),
      );
      assert.equal(hookRows[0]?.count, 1);
      console.log(`#3 presign_ms=${waitedMs.toFixed(0)} hook=${hookRows[0]?.count}`);
    } finally {
      setResolveApiKeyAttemptOverrideForTest(null);
    }
    setResolveApiKeyAttemptOverrideForTest(async () => {
      throw new Error("key lookup failed");
    });
    try {
      const { status } = await presignOnce();
      assert.equal(status, 200);
      console.log("#3b throw status=200");
    } finally {
      setResolveApiKeyAttemptOverrideForTest(null);
    }
  });

  test("valid key and selected_network increments hook_usage_daily only", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")], {
      stdio: "pipe",
    });
    await db.execute(
      sql`TRUNCATE hook_usage_daily, decision_usage_daily, api_usage, client_usage_daily, ip_rate_limits`,
    );
    const { key } = await createApiKey({ plan: "free", name: "hook-usage" });
    const res = await presignViaRoute({ auth: key, selectedNetwork: "eip155:42220" });
    assert.equal(res.status, 200);
    const hookRows = rowsOf<{ count: number }>(
      await db.execute(sql`SELECT count::int AS count FROM hook_usage_daily WHERE chain = 'eip155:42220'`),
    );
    const decision = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM decision_usage_daily`),
    );
    const usage = rowsOf<{ n: number }>(await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM api_usage`));
    assert.equal(hookRows[0]?.count, 1);
    assert.equal(decision[0]?.n, 0);
    assert.equal(usage[0]?.n, 0);
    console.log(`#1 hook=${hookRows[0]?.count} decision=0 api_usage=0`);
  });

  test("missing, bogus, revoked keys and null recommendation do not increment", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey, revokeApiKey } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE hook_usage_daily, ip_rate_limits`);
    const { key, id } = await createApiKey({ plan: "free" });
    const baseline = await presignViaRoute({ selectedNetwork: "eip155:42220" });
    const bogus = await presignViaRoute({ auth: "vouch_live_deadbeef", selectedNetwork: "eip155:42220" });
    assert.equal(JSON.stringify(bogus.body), JSON.stringify(baseline.body));
    const nullRec = await presignViaRoute({ auth: key, recommendation: null, selectedNetwork: "eip155:42220" });
    assert.equal(nullRec.body.recommendation, null);
    await revokeApiKey(id);
    const revoked = await presignViaRoute({ auth: key, selectedNetwork: "eip155:42220" });
    assert.equal(JSON.stringify(revoked.body), JSON.stringify(baseline.body));
    const n = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM hook_usage_daily`),
    )[0]?.n;
    assert.equal(n, 0);
    console.log(`#2 hook sum=${n}`);
  });

  test("keyed presign without selected_network or query network does not increment", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE hook_usage_daily, ip_rate_limits`);
    const { key } = await createApiKey({ plan: "free" });
    const res = await presignViaRoute({ auth: key });
    assert.equal(res.status, 200);
    const n = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM hook_usage_daily`),
    )[0]?.n;
    assert.equal(n, 0);
    console.log(`#2b no network hook sum=${n}`);
  });

  test("bogus selected_network still returns 200 with keyless-equivalent body", async () => {
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { key } = await createApiKey({ plan: "free" });
    for (const selectedNetwork of ["eip155:999999", "???", "", "x".repeat(300)]) {
      const baseline = await presignViaRoute();
      const keyed = await presignViaRoute({ auth: key, selectedNetwork });
      assert.equal(keyed.status, 200);
      assert.equal(JSON.stringify(keyed.body), JSON.stringify(baseline.body));
    }
    console.log("#1b bogus selected_network status=200 body=same");
  });

  test("keyed presign with only captureUsageNetwork does not increment hook_usage", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE hook_usage_daily, ip_rate_limits`);
    const { key } = await createApiKey({ plan: "free", name: "capture-only" });
    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    setMcpDepsForTest(presignMcpDeps());
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    try {
      const req = new NextRequest("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `198.51.100.${++ipSeq}`,
          authorization: `Bearer ${key}`,
        },
        body: defaultPresignBody(),
      });
      const res = await handleKeylessCheckRoute(req, "rest:presign", async (r, deps) => {
        deps.captureUsageNetwork?.("eip155:42220");
        return handlePresign(r, deps);
      });
      assert.equal(res.status, 200);
      while (pending.length) await pending.shift()!();
      const n = rowsOf<{ n: number }>(
        await db.execute(sql`SELECT COALESCE(sum(count), 0)::int AS n FROM hook_usage_daily`),
      )[0]?.n;
      assert.equal(n, 0);
      console.log(`#2c capture-only hook sum=${n}`);
    } finally {
      setAfterResponseSchedulerForTest(null);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    }
  });

  test("without hook_usage_daily table presign still answers 200", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS hook_usage_daily`);
    try {
      const res = await presignViaRoute();
      assert.equal(res.status, 200);
      console.log("#3 dropped table status=200");
    } finally {
      execFileSync(
        "psql",
        [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
        { stdio: "pipe" },
      );
    }
  });

  test("account deletion without hook_usage_daily still completes", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS hook_usage_daily`);
    const owner = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const keyId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(accounts).values({ id: owner, email: "hook-no-table@example.com", plan: "free" });
    await db.insert(apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "hook-no-table-hash",
      plan: "free",
      ownerRelation: "external",
    });
    const del = await deleteAccountForOwner(owner);
    assert.equal(del.status, "deleted", JSON.stringify(del));
    console.log("#4 account delete without hook table=deleted");
    execFileSync(
      "psql",
      [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
      { stdio: "pipe" },
    );
  });

  test("monthly freeze without hook_usage_daily matches legacy decision-only counts", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadMonthlyDecisionUsage, parseMonthlyUsageQuery } = await import("@/lib/api/decision-usage");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(sql`DROP TABLE IF EXISTS hook_usage_daily`);
    await db.execute(sql`TRUNCATE decision_usage_daily, decision_usage_monthly_published`);
    const owner = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const keyId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(accounts).values({ id: owner, email: "monthly-legacy@example.com", plan: "free" });
    await db.insert(apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "monthly-legacy-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 4)`,
    );
    const parsed = parseMonthlyUsageQuery("eip155:42220", "2026-10");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const data = await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    const external = data.relations.find((r) => r.owner_relation === "external");
    assert.equal(external?.owners, "<3");
    assert.equal(external?.calls, undefined);
    assert.equal(external?.hook_calls, undefined);
    const published = rowsOf<{ calls: number; hook_calls: number }>(
      await db.execute(
        sql`SELECT calls::int AS calls, hook_calls::int AS hook_calls
            FROM decision_usage_monthly_published
            WHERE month = '2026-10-01'::date AND chain = 'eip155:42220' AND relation = 'external'`,
      ),
    );
    assert.equal(published[0]?.calls, 4);
    assert.equal(published[0]?.hook_calls, 0);
    console.log(`#4b monthly without hook table stored decision=${published[0]?.calls} hook=0`);
    // 列も無い DB（SQL を流す前）でも、締まった月は判定の件数だけで固定できる。
    await db.execute(sql`ALTER TABLE decision_usage_monthly_published DROP COLUMN IF EXISTS hook_calls`);
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES ('2026-09-05'::date, ${keyId}::uuid, 'eip155:42220', 7)`,
    );
    const noColumn = parseMonthlyUsageQuery("eip155:42220", "2026-09");
    if (!noColumn.ok) throw new Error("2026-09 must parse");
    const older = await loadMonthlyDecisionUsage(noColumn, new Date("2026-11-04T00:00:00.000Z"));
    const olderExternal = older.relations.find((r) => r.owner_relation === "external");
    assert.equal(olderExternal?.owners, "<3");
    assert.equal(olderExternal?.calls, undefined);
    assert.equal(olderExternal?.hook_calls, undefined);
    const storedNoColumn = rowsOf<{ calls: number }>(
      await db.execute(
        sql`SELECT calls::int AS calls FROM decision_usage_monthly_published
            WHERE month = '2026-09-01'::date AND chain = 'eip155:42220' AND relation = 'external'`,
      ),
    );
    assert.equal(storedNoColumn[0]?.calls, 7);
    execFileSync(
      "psql",
      [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
      { stdio: "pipe" },
    );
  });

  test("account deletion rekeys hook_usage and monthly freeze splits decision and hook calls", async () => {
    execFileSync(
      "psql",
      [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-24-hook-usage-daily.sql")],
      { stdio: "pipe" },
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
    const { loadMonthlyDecisionUsage, parseMonthlyUsageQuery } = await import("@/lib/api/decision-usage");
    const { accounts, apiKeys } = await import("@/lib/db/schema");
    const db = getDb()!;
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.execute(sql`TRUNCATE hook_usage_daily, decision_usage_daily, decision_usage_monthly_published`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(accounts).values({ id: owner, email: "hook-owner@example.com", plan: "free" });
    await db.insert(apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "hook-test-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.execute(
      sql`INSERT INTO decision_usage_daily (day, api_key_id, chain, count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 2)`,
    );
    await db.execute(
      sql`INSERT INTO hook_usage_daily (day, api_key_id, chain, count) VALUES ('2026-10-05'::date, ${keyId}::uuid, 'eip155:42220', 3)`,
    );
    const del = await deleteAccountForOwner(owner);
    assert.equal(del.status, "deleted", JSON.stringify(del));
    assert.equal(
      rowsOf<{ n: number }>(
        await db.execute(sql`SELECT count(*)::int AS n FROM hook_usage_daily WHERE api_key_id = ${keyId}::uuid`),
      )[0]?.n,
      0,
    );
    const hookDetached = rowsOf<{ count: number; relation_snapshot: string }>(
      await db.execute(
        sql`SELECT count::int AS count, relation_snapshot FROM hook_usage_daily WHERE chain = 'eip155:42220'`,
      ),
    );
    assert.equal(hookDetached.length, 1);
    assert.equal(hookDetached[0]?.count, 3);
    assert.equal(hookDetached[0]?.relation_snapshot, "external");
    const parsed = parseMonthlyUsageQuery("eip155:42220", "2026-10");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    await loadMonthlyDecisionUsage(parsed, new Date("2026-11-04T00:00:00.000Z"));
    const published = rowsOf<{ owners: number; calls: number; hook_calls: number }>(
      await db.execute(
        sql`SELECT owners::int AS owners, calls::int AS calls, hook_calls::int AS hook_calls
            FROM decision_usage_monthly_published
            WHERE month = '2026-10-01'::date AND chain = 'eip155:42220' AND relation = 'external'`,
      ),
    );
    assert.equal(published[0]?.calls, 2);
    assert.equal(published[0]?.hook_calls, 3);
    assert.equal(published[0]?.owners, 1);
    console.log(`#5 monthly external decision=${published[0]?.calls} hook=${published[0]?.hook_calls}`);
  });
}