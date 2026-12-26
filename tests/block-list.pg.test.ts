// block-list 統合（TEST_DATABASE_URL 必須）。
// dropdb --if-exists vouch_blk; createdb -T vouch_test vouch_blk
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("block-list pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";
  delete process.env.KEYLESS_DAILY_X402;

  const PAY = "0x0000000000000000000000000000000000000abc";
  const payeeId = `eip155:8453:${PAY}`;
  const URL = "https://block-list-check.example/x";

  async function seedListing(db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const rid = resourceId("GET", URL);
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
    );
    await db.insert(schema.x402Endpoints).values({
      resourceKey: `GET ${URL}`,
      resourceUrl: URL,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY,
      payeeId,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: URL,
      resourceId: rid,
    });
    return rid;
  }

  const passthroughCache = ((fn: () => Promise<unknown>) => async () => fn()) as NonNullable<
    Parameters<typeof import("@/lib/api/check-seller-cache").__setCheckSellerCacheForTests>[0]
  >;

  test("keyed caller still sees global blacklist without a per-key row", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "glob@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "glob-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const out = await checkSeller(
      {
        ...mcpDeps(),
        apiKeyId: keyId,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      },
      { url: URL, method: "GET" },
    );
    assert.equal(out.recommendation, "BLOCK");
    assert.ok(out.reason_codes.includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("keyless check: global blacklist returns BLOCK", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const db = getDb()!;
    await seedListing(db);
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const out = await checkSeller(
      { ...mcpDeps(), captureUsageNetwork: () => {} },
      { url: URL, method: "GET" },
    );
    assert.equal(out.recommendation, "BLOCK");
    assert.ok(out.reason_codes.includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("keyed customer list does not leak through shared cache to keyless", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const { unstable_cache } = await import("next/cache");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "blk@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "blk-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({
      apiKeyId: keyId,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);

    const keyed = await checkSeller(
      {
        ...mcpDeps(),
        apiKeyId: keyId,
        captureUsageNetwork: () => {},
      },
      { url: URL, method: "GET" },
    );
    assert.equal(keyed.recommendation, "BLOCK");

    const keyless = await checkSeller(
      { ...mcpDeps(), captureUsageNetwork: () => {} },
      { url: URL, method: "GET" },
    );
    assert.notEqual(keyless.recommendation, "BLOCK", "another caller's private list must not leak");
    __setCheckSellerCacheForTests(null);
  });

  test("shared cache hit does not carry a list result", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { getCheckSellerCached, __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } =
      await import("@/lib/api/check-seller-cache");
    const { unstable_cache } = await import("next/cache");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "blk2@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "blk2-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({
      apiKeyId: keyId,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(unstable_cache);

    const input = { url: URL, method: "GET" as const };
    const baseDeps = { ...mcpDeps(), captureUsageNetwork: () => {} };
    const keylessDeps = baseDeps;
    const keyedDeps = { ...baseDeps, apiKeyId: keyId, manualListSession: new (await import("@/lib/decision/manual-list-enforce")).ManualListLookupSession() };

    const keylessFirst = await getCheckSellerCached(keylessDeps, input);
    assert.notEqual(keylessFirst.recommendation, "BLOCK");
    assert.ok(!keylessFirst.reason_codes.includes("operator_blacklist"));
    const keyed = await getCheckSellerCached(keyedDeps, input);
    assert.equal(keyed.recommendation, "BLOCK");
    const keylessSecond = await getCheckSellerCached(keylessDeps, input);
    assert.deepEqual(keylessSecond.reason_codes, keylessFirst.reason_codes);
    assert.notEqual(keylessSecond.recommendation, "BLOCK");
    assert.ok(!keylessSecond.reason_codes.includes("operator_blacklist"));

    const [a, b] = await Promise.all([
      getCheckSellerCached(keyedDeps, input),
      getCheckSellerCached(keylessDeps, input),
    ]);
    assert.equal(a.recommendation, "BLOCK");
    assert.notEqual(b.recommendation, "BLOCK");
    assert.ok(!b.reason_codes.includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("keyed presign blocks pay_to on caller list only", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const keyId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const owner = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "pre@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "pre-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({
      apiKeyId: keyId,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();

    const challenge = {
      x402Version: 2,
      resource: { url: URL, mimeType: "application/json" },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          payTo: PAY,
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          amount: "1000",
        },
      ],
    };
    const body = { challenge, url: URL, method: "GET" };
    const deps = {
      ...mcpDeps(),
      apiKeyId: keyId,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const req = new Request("https://vet402.com/api/v1/check/presign", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer dummy" },
      body: JSON.stringify(body),
    });
    const keyedRes = await handlePresign(req, deps);
    const keyedBodyText = await keyedRes.clone().text();
    assert.equal(keyedRes.status, 200, keyedBodyText);
    const keyedJson = (await keyedRes.json()) as { recommendation: string; reason_codes: string[] };
    assert.equal(keyedJson.recommendation, "BLOCK");
    assert.ok(keyedJson.reason_codes.includes("operator_blacklist"));

    const keylessDeps = { ...mcpDeps(), captureUsageNetwork: () => {} };
    const keylessRes = await handlePresign(req, keylessDeps);
    const keylessJson = (await keylessRes.json()) as { recommendation: string };
    assert.notEqual(keylessJson.recommendation, "BLOCK");
  });

  test("mouths: one listed wallet BLOCKs only that caller and only that batch item", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { decidePayerWithManualList, decidePayeeWithManualList, ManualListLookupSession } = await import(
      "@/lib/decision/manual-list-enforce",
    );
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const URL2 = "https://block-list-check.example/y";
    const PAY2 = "0x0000000000000000000000000000000000000def";
    await seedListing(db);
    await db.insert(schema.x402Endpoints).values({
      resourceKey: `GET ${URL2}`,
      resourceUrl: URL2,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY2,
      payeeId: `eip155:8453:${PAY2}`,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: URL2,
      resourceId: (await import("@/lib/ids/canonical")).resourceId("GET", URL2),
    });
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const otherKey = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const owner2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    await db.execute(
      sql`DELETE FROM api_keys WHERE id IN (${keyId}::uuid, ${otherKey}::uuid) OR user_id IN (${owner}::uuid, ${owner2}::uuid)`,
    );
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${owner}::uuid, ${owner2}::uuid)`);
    await db.insert(schema.accounts).values([
      { id: owner, email: "m1@example.com", plan: "free" },
      { id: owner2, email: "m2@example.com", plan: "free" },
    ]);
    await db.insert(schema.apiKeys).values([
      { id: keyId, userId: owner, keyHash: "m1-hash", plan: "free", ownerRelation: "external" },
      { id: otherKey, userId: owner2, keyHash: "m2-hash", plan: "free", ownerRelation: "external" },
    ]);
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const input = { url: URL, method: "GET" as const };
    const cap = () => {};
    const keylessDeps = { ...mcpDeps(), captureUsageNetwork: cap };

    await db.insert(schema.customerLists).values({
      apiKeyId: keyId,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();

    const listSession = new ManualListLookupSession();
    const keyedDeps = { ...mcpDeps(), apiKeyId: keyId, manualListSession: listSession, captureUsageNetwork: cap };
    const keyed = await checkSeller(keyedDeps, input);
    assert.equal(keyed.recommendation, "BLOCK");
    assert.ok(keyed.reason_codes.includes("operator_blacklist"));

    const keylessAfter = await checkSeller(keylessDeps, input);
    assert.notEqual(keylessAfter.recommendation, "BLOCK");
    assert.ok(!keylessAfter.reason_codes.includes("operator_blacklist"));

    const otherAfter = await checkSeller(
      { ...mcpDeps(), apiKeyId: otherKey, manualListSession: new ManualListLookupSession(), captureUsageNetwork: cap },
      input,
    );
    assert.notEqual(otherAfter.recommendation, "BLOCK");
    assert.ok(!otherAfter.reason_codes.includes("operator_blacklist"));

    const batchRes = await handleCheckBatch(
      new Request("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ url: URL }, { url: URL2 }] }),
      }),
      { apiKeyId: keyId, plan: "pro" },
      keyedDeps,
    );
    const batch = (await batchRes.json()) as { items: Array<Record<string, unknown>> };
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.notEqual(batch.items[1]?.recommendation, "BLOCK");

    const depsBase = mcpDeps();
    const resolved = await depsBase.resolve(URL, { method: "GET" });
    assert.ok(resolved.resource);
    const ref = resolved.resource;
    const payerDec = await decidePayerWithManualList(
      depsBase.decide,
      { role: "payer", observatoryId: ref.observatory_id, skipScore: true },
      { apiKeyId: keyId, resource: ref, session: listSession },
    );
    assert.equal(payerDec?.recommendation, "BLOCK");

    const payeeDec = await decidePayeeWithManualList(
      depsBase.decide,
      {
        role: "payee",
        observatoryId: ref.observatory_id,
        payerId: "eip155:8453:0x00000000000000000000000000000000000000bb",
      },
      {
        apiKeyId: keyId,
        payerWallet: "0x00000000000000000000000000000000000000bb",
        resource: ref,
        session: listSession,
      },
    );
    assert.equal(payeeDec?.recommendation, "BLOCK");

    const challenge = {
      x402Version: 2,
      resource: { url: URL, mimeType: "application/json" },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          payTo: PAY,
          asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          amount: "1000",
        },
      ],
    };
    const preRes = await handlePresign(
      new Request("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge, url: URL, method: "GET" }),
      }),
      keyedDeps,
    );
    const preJson = (await preRes.json()) as { recommendation: string; reason_codes: string[] };
    assert.equal(preJson.recommendation, "BLOCK");
    assert.ok(preJson.reason_codes.includes("operator_blacklist"));

    __setCheckSellerCacheForTests(null);
  });

  test("legacy prefetch without listWallets is ignored and list still BLOCKs", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const {
      getCheckSellerCached,
      __setCheckSellerCacheForTests,
      __resetCheckSellerLatencyHelpersForTests,
      checkSellerCacheKey,
      checkSellerFreezeForCache,
      prefetchedByStoreKeyForTests,
    } = await import("@/lib/api/check-seller-cache");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "leg@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "leg-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    const store = new Map<string, import("@/lib/api/check-seller-cache").CheckSellerCachedPayload>();
    const legacyCache = ((fn: () => Promise<unknown>, keys?: string[]) => {
      return async () => {
        const k = (keys ?? []).join("|");
        const hit = store.get(k);
        if (hit) return hit;
        const value = (await fn()) as import("@/lib/api/check-seller-cache").CheckSellerCachedPayload;
        const legacy = { ...value, listWallets: undefined };
        store.set(k, legacy);
        return legacy;
      };
    }) as typeof passthroughCache;
    __setCheckSellerCacheForTests(legacyCache);
    const input = { url: URL, method: "GET" as const };
    await getCheckSellerCached(
      { ...mcpDeps(), captureUsageNetwork: () => {} },
      input,
    );
    const blocked = await getCheckSellerCached(
      {
        ...mcpDeps(),
        apiKeyId: keyId,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      },
      input,
    );
    assert.equal(blocked.recommendation, "BLOCK");
    __setCheckSellerCacheForTests(null);
  });

  test("batch: manual list unreadable marks items with payees temporarily_unavailable", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await seedListing(db);
    const keyId = "11111111-1111-4111-8111-111111111111";
    const owner = "22222222-2222-4222-8222-222222222222";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "bat@example.com", plan: "pro" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "bat-hash",
      plan: "pro",
      ownerRelation: "external",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const orig = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async function () {
      throw new Error("manual_list_unavailable");
    };
    try {
      const deps = {
        ...mcpDeps(),
        apiKeyId: keyId,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      };
      const res = await handleCheckBatch(
        new Request("https://vet402.com/api/v1/check/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [{ url: URL }] }),
        }),
        { apiKeyId: keyId, plan: "pro" },
        deps,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { items: Array<{ error?: string }> };
      assert.equal(body.items[0]?.error, "temporarily_unavailable");
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = orig;
      __setCheckSellerCacheForTests(null);
    }
  });
}