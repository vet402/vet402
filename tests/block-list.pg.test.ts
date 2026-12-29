// block-list 統合（TEST_DATABASE_URL 必須）。
// dropdb --if-exists vouch_blk; createdb -T vouch_test vouch_blk
// golden: tests/fixtures/block-list-no-list-golden/generate-golden.mts を main のソースで実行して作る。
// 比較では as_of・receipt・scored_at・signature_envelope を除く（helpers/block-list-golden.ts）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { goldenMouthExpected, stableJson } from "./helpers/block-list-golden";
import { captureNoListMouths } from "./helpers/block-list-mouths";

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
  const URL = "https://block-list-check.example/weather";
  const LISTING_OBS_ID = "00000000-0000-4000-8000-000000000001";

  const BATCH_KEY_ID = "11111111-1111-4111-8111-111111111111";
  const BATCH_OWNER = "22222222-2222-4222-8222-222222222222";

  // CI は全部の pg の試験を 1 つの DB で順に回す。行を残すと後のファイルが落ちる。
  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, x402_l1_purchases, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
    );
  });

  async function seedBatchKey(db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    await db.execute(
      sql`DELETE FROM api_keys WHERE id = ${BATCH_KEY_ID}::uuid OR user_id = ${BATCH_OWNER}::uuid`,
    );
    await db.execute(sql`DELETE FROM accounts WHERE id = ${BATCH_OWNER}::uuid`);
    await db.insert(schema.accounts).values({ id: BATCH_OWNER, email: "batch@example.com", plan: "pro" });
    await db.insert(schema.apiKeys).values({
      id: BATCH_KEY_ID,
      userId: BATCH_OWNER,
      keyHash: "batch-hash",
      plan: "pro",
      ownerRelation: "external",
    });
  }

  async function seedListing(db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const rid = resourceId("GET", URL);
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
    );
    await db.insert(schema.x402Endpoints).values({
      id: LISTING_OBS_ID,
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
    const {
      getCheckSellerCached,
      __setCheckSellerCacheForTests,
      __resetCheckSellerLatencyHelpersForTests,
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

  test("no customer list: every answer is the one main gives (times and signatures stripped)", async () => {
    const golden = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/block-list-no-list-golden/golden.json"), "utf8")) as {
      mouths: Record<string, unknown>;
    };
    const { decidePayerWithManualList, decidePayeeWithManualList, ManualListLookupSession } = await import(
      "@/lib/decision/manual-list-enforce",
    );
    const session = new ManualListLookupSession();
    const mouths = await captureNoListMouths(
      { manualListSession: session },
      (deps, input, ref) =>
        decidePayerWithManualList((deps as { decide: never }).decide, input, { apiKeyId: undefined, resource: ref, session }),
      (deps, input, ref) =>
        decidePayeeWithManualList((deps as { decide: never }).decide, input, {
          apiKeyId: undefined,
          payerWallet: "0x00000000000000000000000000000000000000bb",
          resource: ref,
          session,
        }),
    );
    // 場面ごとに比べる。まとめて比べると、どの場面が違うのか読めない。
    assert.deepEqual(Object.keys(mouths).sort(), Object.keys(golden.mouths).sort());
    for (const name of Object.keys(golden.mouths)) {
      assert.equal(stableJson(mouths[name]), stableJson(goldenMouthExpected(name, golden.mouths[name])), name);
    }
    const alternatives = (mouths.alternatives as { check_x402_seller: { alternatives: unknown[] } }).check_x402_seller.alternatives;
    assert.equal(alternatives.length, 3, "a Solana address and a missing address both stay");
  });

  test("mcp route: check_x402_seller reads caller api key once", async () => {
    let keyReads = 0;
    const { __setKeyResolveReadCounterForTests } = await import("@/lib/keyless-daily/gate");
    __setKeyResolveReadCounterForTests(() => {
      keyReads += 1;
    });
    try {
      const db = (await import("@/lib/db/client")).getDb()!;
      const { invalidateDecisionCache } = await import("@/lib/decision/decide");
      await seedListing(db);
      invalidateDecisionCache();
      const { POST } = await import("@/app/api/mcp/route");
      const { NextRequest } = await import("next/server");
      const req = new NextRequest("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-real-ip": "203.0.113.88",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "check_x402_seller", arguments: { url: URL, method: "GET" } },
        }),
      });
      assert.equal((await POST(req)).status, 200);
      assert.equal(keyReads, 1);
    } finally {
      __setKeyResolveReadCounterForTests(null);
    }
  });

  test("catalog_pay_to on list blocks when verified pay_to differs", async () => {
    const CATALOG = "0x00000000000000000000000000000000000000c1";
    const VERIFIED = "0x00000000000000000000000000000000000000e1";
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { decidePayerWithManualList, ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const catUrl = "https://block-list-check.example/catalog-split";
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, x402_l1_purchases RESTART IDENTITY CASCADE`,
    );
    const rid = resourceId("GET", catUrl);
    const inserted = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `GET ${catUrl}`,
        resourceUrl: catUrl,
        method: "GET",
        network: "eip155:8453",
        payTo: CATALOG,
        payeeId: `eip155:8453:${CATALOG}`,
        priceAmount: "1000",
        status: "active",
        canonicalUrl: catUrl,
        resourceId: rid,
      })
      .returning();
    const endpointId = inserted[0]!.id;
    await db.insert(schema.x402L0Probes).values({
      endpointId,
      probedAt: new Date("2026-01-01T00:00:00Z"),
      method: "GET",
      verdict: "pass",
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"a".repeat(64)}`,
      attemptedAt: new Date("2026-01-01T00:00:00Z"),
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      payTo: VERIFIED,
      amountUnits: "1000",
      spentUnits: "1000",
      latencyMs: 100,
      l2Schema: "no_declaration",
    });
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "cat@example.com", plan: "pro" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "cat-hash",
      plan: "pro",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: CATALOG, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const session = new ManualListLookupSession();
    const deps = {
      ...mcpDeps(),
      apiKeyId: keyId,
      manualListSession: session,
      captureUsageNetwork: () => {},
    };
    const checkOut = await checkSeller(deps, { url: catUrl, method: "GET" });
    assert.equal(checkOut.recommendation, "BLOCK");
    assert.ok(checkOut.reason_codes.includes("operator_blacklist"));
    const batch = (await (
      await handleCheckBatch(
        new Request("https://vet402.com/api/v1/check/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [{ url: catUrl }] }),
        }),
        { apiKeyId: keyId, plan: "pro" },
        deps,
      )
    ).json()) as { items: Array<{ recommendation?: string; reason_codes?: string[] }> };
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.ok(batch.items[0]?.reason_codes?.includes("operator_blacklist"));
    const resolved = await deps.resolve(catUrl, { method: "GET" });
    const payerDec = await decidePayerWithManualList(
      deps.decide,
      { role: "payer", observatoryId: resolved.resource!.observatory_id, skipScore: true },
      { apiKeyId: keyId, resource: resolved.resource!, session },
    );
    assert.equal(payerDec?.recommendation, "BLOCK");
    assert.ok(payerDec?.reason_codes.includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("manual list unreadable: check presign decision and mcp answer 503 without ALLOW", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const { POST } = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    await seedListing(db);
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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
      const checkRes = await handleCheck(
        new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}&method=GET`),
        deps,
      );
      assert.equal(checkRes.status, 503);
      assert.deepEqual(await checkRes.json(), { error: "temporarily_unavailable" });
      const presignRes = await handlePresign(
        new Request("https://vet402.com/api/v1/check/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challenge: {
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
            },
            url: URL,
            method: "GET",
          }),
        }),
        deps,
      );
      assert.equal(presignRes.status, 503);
      assert.deepEqual(await presignRes.json(), { error: "temporarily_unavailable" });
      const rid = (await import("@/lib/ids/canonical")).resourceId("GET", URL);
      const decRes = await GET(
        new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer`, {
          headers: { "x-real-ip": "203.0.113.55" },
        }),
        { params: Promise.resolve({ resourceId: rid }) },
      );
      assert.equal(decRes.status, 503);
      const decBody = await decRes.json();
      assert.equal(decBody.error, "decision_unavailable");
      const mcpRes = await POST(
        new NextRequest("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-real-ip": "203.0.113.44",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "check_x402_seller", arguments: { url: URL, method: "GET" } },
          }),
        }),
      );
      assert.equal(mcpRes.status, 503);
      assert.deepEqual(await mcpRes.json(), { error: "temporarily_unavailable" });
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = orig;
      __setCheckSellerCacheForTests(null);
    }
  });

  test("mouths matrix: safe_pay_plan follows list scope like check", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { registerVet402Tools, TOOL_NAMES } = await import("@/lib/mcp/tools");
    const { createMcpHandler } = await import("mcp-handler");
    const { MCP_SERVER_INFO } = await import("@/app/api/mcp/route");
    const { SERVER_INSTRUCTIONS } = await import("@/lib/mcp/text");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const owner2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const siblingKey = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const otherKey = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await seedListing(db);
    await db.execute(
      sql`DELETE FROM api_keys WHERE id IN (${keyId}::uuid, ${siblingKey}::uuid, ${otherKey}::uuid) OR user_id IN (${owner}::uuid, ${owner2}::uuid)`,
    );
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${owner}::uuid, ${owner2}::uuid)`);
    await db.insert(schema.accounts).values([
      { id: owner, email: "mx1@example.com", plan: "free" },
      { id: owner2, email: "mx2@example.com", plan: "free" },
    ]);
    await db.insert(schema.apiKeys).values([
      { id: keyId, userId: owner, keyHash: "mx1", plan: "free", ownerRelation: "external" },
      { id: siblingKey, userId: owner, keyHash: "mx1b", plan: "free", ownerRelation: "external" },
      { id: otherKey, userId: owner2, keyHash: "mx2", plan: "free", ownerRelation: "external" },
    ]);
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const input = { url: URL, method: "GET" as const };
    const cap = () => {};
    const baseline = await checkSeller({ ...mcpDeps(), captureUsageNetwork: cap }, input);
    assert.notEqual(baseline.recommendation, "BLOCK");

    async function safePlanRec(deps: import("@/lib/mcp/check-seller-deps").CheckSellerDeps) {
      const seller = await checkSeller(deps, input);
      const { safePayPlanOf } = await import("@/lib/mcp/tools");
      return { seller, plan: safePayPlanOf(URL, seller) };
    }

    const scenarios: Array<{
      name: string;
      seed: () => Promise<void>;
      apiKeyId: string | undefined;
      expectBlock: boolean;
      unreadable?: boolean;
    }> = [
      {
        name: "global list",
        seed: async () => {
          await db.insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY, listType: "blacklist" });
        },
        apiKeyId: undefined,
        expectBlock: true,
      },
      {
        name: "own list",
        seed: async () => {
          await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: PAY, listType: "blacklist" });
        },
        apiKeyId: keyId,
        expectBlock: true,
      },
      {
        name: "sibling key",
        seed: async () => {
          await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: PAY, listType: "blacklist" });
        },
        apiKeyId: siblingKey,
        expectBlock: true,
      },
      {
        name: "other key",
        seed: async () => {
          await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: PAY, listType: "blacklist" });
        },
        apiKeyId: otherKey,
        expectBlock: false,
      },
      {
        name: "no list",
        seed: async () => {},
        apiKeyId: keyId,
        expectBlock: false,
      },
    ];

    for (const scenario of scenarios) {
      await db.execute(sql`TRUNCATE customer_lists RESTART IDENTITY`);
      await scenario.seed();
      invalidateDecisionCache();
      const session = new ManualListLookupSession();
      const deps = {
        ...mcpDeps(),
        apiKeyId: scenario.apiKeyId,
        manualListSession: session,
        captureUsageNetwork: cap,
      };
      const { seller, plan } = await safePlanRec(deps);
      if (scenario.expectBlock) {
        assert.equal(seller.recommendation, "BLOCK", scenario.name);
        assert.equal(plan.recommendation, "BLOCK", scenario.name);
      } else {
        assert.notEqual(seller.recommendation, "BLOCK", scenario.name);
        assert.equal(seller.recommendation, baseline.recommendation, scenario.name);
        assert.equal(plan.recommendation, baseline.recommendation, scenario.name);
      }
    }

    await db.execute(sql`TRUNCATE customer_lists RESTART IDENTITY`);
    invalidateDecisionCache();
    const unreadableOrig = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async function () {
      throw new Error("manual_list_unavailable");
    };
    try {
      const deps = {
        ...mcpDeps(),
        apiKeyId: keyId,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: cap,
      };
      await assert.rejects(() => checkSeller(deps, input), /manual_list_unavailable/);
      const state = { unavailable: false };
      const handler = createMcpHandler(
        (server) => registerVet402Tools(server, deps, state),
        { serverInfo: { ...MCP_SERVER_INFO }, instructions: SERVER_INSTRUCTIONS },
      );
      const res = await handler(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: TOOL_NAMES.safePayPlan, arguments: { url: URL, method: "GET" } },
          }),
        }),
      );
      const text = await res.text();
      assert.equal(res.status, 200);
      assert.match(text, /temporarily_unavailable/);
      assert.equal(state.unavailable, true);
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = unreadableOrig;
      __setCheckSellerCacheForTests(null);
    }
  });

  test("presign: not-in-catalog pay_to on global blacklist returns full BLOCK shape", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const notListed = "https://not-listed.example/pay";
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
    );
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    const challenge = {
      x402Version: 2,
      resource: { url: notListed, mimeType: "application/json" },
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
    const deps = { ...mcpDeps(), captureUsageNetwork: () => {}, manualListSession: new ManualListLookupSession() };
    const res = await handlePresign(
      new Request("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge, url: notListed, method: "GET" }),
      }),
      deps,
    );
    const body = (await res.json()) as {
      recommendation: string;
      reason_codes: string[];
      reasons: Array<{ code: string }>;
      next_action: { action_kind: string; reason_code: string } | string;
      not_in_catalog?: boolean;
      spending_halted: boolean | null;
    };
    assert.equal(res.status, 200);
    assert.equal(body.recommendation, "BLOCK");
    assert.equal(body.reason_codes[0], "operator_blacklist");
    assert.equal(body.reasons[0]?.code, "operator_blacklist");
    const next = body.next_action;
    assert.equal(typeof next === "object" ? next.action_kind : next, "abort");
    assert.equal(typeof next === "object" ? next.reason_code : null, "score_blocked");
    assert.equal(body.not_in_catalog, true);
    assert.equal(body.spending_halted, null);
  });

  test("catalog seller without list hit: manual list DB read happens once", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const rid = await seedListing(db);
    const sibUrl = `${URL}?sib=warmup`;
    await db.insert(schema.x402Endpoints).values({
      id: "00000000-0000-4000-8000-000000000701",
      resourceKey: `GET ${sibUrl}`,
      resourceUrl: sibUrl,
      method: "GET",
      network: "eip155:1",
      payTo: "0x0000000000000000000000000000000000000701",
      payeeId: "eip155:1:0x0000000000000000000000000000000000000701",
      priceAmount: "1000",
      status: "active",
      canonicalUrl: sibUrl,
      resourceId: rid,
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    let reads = 0;
    const { __setManualListBatchReadCounterForTests } = await import("@/lib/db/customer-lists");
    __setManualListBatchReadCounterForTests(() => {
      reads += 1;
    });
    try {
      await checkSeller(
        {
          ...mcpDeps(),
          apiKeyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          manualListSession: new ManualListLookupSession(),
          captureUsageNetwork: () => {},
        },
        { url: URL, method: "GET" },
      );
      assert.equal(reads, 1);
    } finally {
      __setManualListBatchReadCounterForTests(null);
      __setCheckSellerCacheForTests(null);
    }
  });

  test("batch: three distinct payees batch manual list lookup once", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    const pay1 = "0x0000000000000000000000000000000000000001";
    const pay2 = "0x0000000000000000000000000000000000000002";
    const pay3 = "0x0000000000000000000000000000000000000003";
    const url1 = "https://batch-one.example/x";
    const url2 = "https://batch-two.example/x";
    const url3 = "https://batch-three.example/x";
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
    );
    await seedBatchKey(db);
    const obs = ["00000000-0000-4000-8000-000000000101", "00000000-0000-4000-8000-000000000102", "00000000-0000-4000-8000-000000000103"];
    const urls = [url1, url2, url3];
    const pays = [pay1, pay2, pay3];
    for (let i = 0; i < 3; i++) {
      await db.insert(schema.x402Endpoints).values({
        id: obs[i]!,
        resourceKey: `GET ${urls[i]}`,
        resourceUrl: urls[i]!,
        method: "GET",
        network: "eip155:8453",
        payTo: pays[i]!,
        payeeId: `eip155:8453:${pays[i]}`,
        priceAmount: "1000",
        status: "active",
        canonicalUrl: urls[i]!,
        resourceId: resourceId("GET", urls[i]!),
      });
    }
    await db.insert(schema.customerLists).values({
      apiKeyId: BATCH_KEY_ID,
      wallet: pay1,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    let reads = 0;
    const { __setManualListBatchReadCounterForTests } = await import("@/lib/db/customer-lists");
    __setManualListBatchReadCounterForTests(() => {
      reads += 1;
    });
    try {
      const res = await handleCheckBatch(
        new Request("https://vet402.com/api/v1/check/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [{ url: url1 }, { url: url2 }, { url: url3 }] }),
        }),
        { apiKeyId: BATCH_KEY_ID, plan: "pro" },
        { ...mcpDeps(), apiKeyId: BATCH_KEY_ID, captureUsageNetwork: () => {} },
      );
      const batch = (await res.json()) as { items: Array<{ recommendation?: string }> };
      assert.equal(reads, 1);
      assert.equal(batch.items[0]?.recommendation, "BLOCK");
      assert.notEqual(batch.items[1]?.recommendation, "BLOCK");
      assert.notEqual(batch.items[2]?.recommendation, "BLOCK");
    } finally {
      __setManualListBatchReadCounterForTests(null);
      __setCheckSellerCacheForTests(null);
    }
  });

  test("network_unmatched: blocklisted sibling listing becomes BLOCK", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const nuUrl = "https://block-list-nu.example/x";
    const rid = resourceId("GET", nuUrl);
    const sibPay = "0x0000000000000000000000000000000000000b01";
    await db.execute(
      sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`,
    );
    await db.insert(schema.x402Endpoints).values({
      id: LISTING_OBS_ID,
      resourceKey: `GET ${nuUrl}`,
      resourceUrl: nuUrl,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY,
      payeeId,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: nuUrl,
      resourceId: rid,
    });
    const nuSiblingUrl = `${nuUrl}?eth=1`;
    await db.insert(schema.x402Endpoints).values({
      id: "00000000-0000-4000-8000-000000000102",
      resourceKey: `GET ${nuSiblingUrl}`,
      resourceUrl: nuSiblingUrl,
      method: "GET",
      network: "eip155:1",
      payTo: sibPay,
      payeeId: `eip155:1:${sibPay}`,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: nuSiblingUrl,
      resourceId: rid,
    });
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: sibPay,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const out = await checkSeller(
      {
        ...mcpDeps(),
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      },
      { url: nuUrl, method: "GET", network: "eip155:42161" },
    );
    assert.equal(out.network_unmatched, true);
    const sib = out.same_resource_listings?.find((row) => row.network === "eip155:1");
    assert.equal(sib?.recommendation, "BLOCK");
    assert.notEqual(out.recommendation, "BLOCK");
    __setCheckSellerCacheForTests(null);
  });

  test("a listed alternative drops for that caller only and keyless keeps it", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const { sql } = await import("drizzle-orm");
    const altPay = "0x0000000000000000000000000000000000000a11";
    const keptPay = "0x0000000000000000000000000000000000000a77";
    const solPay = "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg";
    const altUrl = "https://block-list-alt.example/v1/weather";
    const keptUrl = "https://block-list-kept.example/weather";
    const solUrl = "https://block-list-sol.example/weather";
    await seedListing(db);
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "onlyalt@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "onlyalt-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values({ apiKeyId: keyId, wallet: altPay, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    const store = new Map<string, unknown>();
    const shared = ((fn: () => Promise<unknown>, keys?: string[]) => async () => {
      const k = (keys ?? []).join("|");
      const hit = store.get(k);
      if (hit) return hit;
      const value = await fn();
      store.set(k, value);
      return value;
    }) as typeof passthroughCache;
    __setCheckSellerCacheForTests(shared);
    const row = (
      endpointId: string,
      host: string,
      resourceUrl: string,
      network: string,
      deliveredCount: number,
      payTo: string,
    ) => ({
      endpointId,
      host,
      resourceUrl,
      network,
      deliveredCount,
      lastDeliveredAt: "2026-11-25T00:00:00.000Z",
      recommendation: "ALLOW" as const,
      schemaHash: null,
      categoryKey: "weather",
      inputShapeHash: null,
      payTo,
    });
    const index = {
      asOf: "2026-12-01T00:00:00.000Z",
      windowDays: 30,
      rows: [
        row("00000000-0000-4000-8000-000000000211", "block-list-alt.example", altUrl, "eip155:8453", 9, altPay),
        row("00000000-0000-4000-8000-000000000212", "block-list-kept.example", keptUrl, "eip155:1", 8, keptPay),
        row("00000000-0000-4000-8000-000000000213", "block-list-sol.example", solUrl, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", 7, solPay),
      ],
    };
    const base = {
      ...mcpDeps(),
      captureUsageNetwork: () => {},
      verdictAlternativesIndex: async () => index,
      verdictAlternativesGate: { isConfirmed: () => true, request: () => {} },
    };
    const input = { url: URL, method: "GET" as const };
    const urls = (seller: { alternatives?: Array<{ resourceUrl: string; network: string | null }> }) =>
      (seller.alternatives ?? []).map((a) => `${a.resourceUrl}|${a.network}`).sort();
    try {
      const keylessFirst = await checkSeller({ ...base, manualListSession: new ManualListLookupSession() }, input);
      assert.deepEqual(urls(keylessFirst), [
        `${keptUrl}|eip155:1`,
        `${altUrl}|eip155:8453`,
        `${solUrl}|solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`,
      ].sort());
      const keyed = await checkSeller(
        { ...base, apiKeyId: keyId, manualListSession: new ManualListLookupSession() },
        input,
      );
      assert.notEqual(keyed.recommendation, "BLOCK");
      assert.deepEqual(urls(keyed), [
        `${keptUrl}|eip155:1`,
        `${solUrl}|solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`,
      ].sort());
      const plan = safePayPlanOf(URL, keyed);
      assert.equal(plan.alternatives.filter((row) => row.pay_automatically && row.resource_url === altUrl).length, 0);
      const keylessSecond = await checkSeller({ ...base, manualListSession: new ManualListLookupSession() }, input);
      assert.ok(urls(keylessSecond).includes(`${altUrl}|eip155:8453`));
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });

  test("safe_pay_plan omits blocklisted alternatives from pay_automatically", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const altPay = "0x0000000000000000000000000000000000000a11";
    const altUrl = "https://block-list-alt.example/safe";
    const keptUrl = "https://block-list-kept.example/weather";
    await seedListing(db);
    const keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "safe@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "safe-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values([
      { apiKeyId: keyId, wallet: PAY, listType: "blacklist" },
      { apiKeyId: keyId, wallet: altPay, listType: "blacklist" },
    ]);
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const baseDeps = mcpDeps();
    const index = {
      asOf: "2026-12-01T00:00:00.000Z",
      windowDays: 30,
      rows: [
        {
          endpointId: "00000000-0000-4000-8000-000000000201",
          host: "block-list-alt.example",
          resourceUrl: altUrl,
          network: "eip155:8453",
          deliveredCount: 9,
          lastDeliveredAt: "2026-11-25T00:00:00.000Z",
          recommendation: "ALLOW" as const,
          schemaHash: null,
          categoryKey: "weather",
          inputShapeHash: null,
          payTo: altPay,
        },
        {
          endpointId: "00000000-0000-4000-8000-000000000209",
          host: "block-list-kept.example",
          resourceUrl: keptUrl,
          network: "eip155:8453",
          deliveredCount: 8,
          lastDeliveredAt: "2026-11-25T00:00:00.000Z",
          recommendation: "ALLOW" as const,
          schemaHash: null,
          categoryKey: "weather",
          inputShapeHash: null,
          payTo: "0x0000000000000000000000000000000000000a77",
        },
      ],
    };
    const gate = { isConfirmed: () => true, request: () => {} };
    const deps = {
      ...baseDeps,
      apiKeyId: keyId,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
      verdictAlternativesIndex: async () => index,
      verdictAlternativesGate: gate,
    };
    const seller = await checkSeller(deps, { url: URL, method: "GET" });
    assert.equal(seller.recommendation, "BLOCK");
    const plan = safePayPlanOf(URL, seller);
    const auto = plan.alternatives.filter((row) => row.pay_automatically && row.resource_url === altUrl);
    assert.equal(auto.length, 0);
    assert.deepEqual((seller.alternatives ?? []).map((a) => a.resourceUrl), [keptUrl]);
    __setCheckSellerCacheForTests(null);
  });

  test("operator blacklist rerun filters alternatives from the blocked bundle", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    const altPay = "0x0000000000000000000000000000000000000a22";
    const altUrl = "https://block-list-alt.example/rerun";
    const keptUrl = "https://block-list-kept.example/weather";
    await seedListing(db);
    const keyId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const owner = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${keyId}::uuid OR user_id = ${owner}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${owner}::uuid`);
    await db.insert(schema.accounts).values({ id: owner, email: "rerun@example.com", plan: "free" });
    await db.insert(schema.apiKeys).values({
      id: keyId,
      userId: owner,
      keyHash: "rerun-hash",
      plan: "free",
      ownerRelation: "external",
    });
    await db.insert(schema.customerLists).values([
      { apiKeyId: keyId, wallet: PAY, listType: "blacklist" },
      { apiKeyId: keyId, wallet: altPay, listType: "blacklist" },
    ]);
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const index = {
      asOf: "2026-12-01T00:00:00.000Z",
      windowDays: 30,
      rows: [
        {
          endpointId: "00000000-0000-4000-8000-000000000301",
          host: "block-list-alt.example",
          resourceUrl: altUrl,
          network: "eip155:8453",
          deliveredCount: 9,
          lastDeliveredAt: "2026-11-25T00:00:00.000Z",
          recommendation: "ALLOW" as const,
          schemaHash: null,
          categoryKey: "weather",
          inputShapeHash: null,
          payTo: altPay,
        },
        {
          endpointId: "00000000-0000-4000-8000-000000000309",
          host: "block-list-kept.example",
          resourceUrl: keptUrl,
          network: "eip155:8453",
          deliveredCount: 8,
          lastDeliveredAt: "2026-11-25T00:00:00.000Z",
          recommendation: "ALLOW" as const,
          schemaHash: null,
          categoryKey: "weather",
          inputShapeHash: null,
          payTo: "0x0000000000000000000000000000000000000a77",
        },
      ],
    };
    const deps = {
      ...mcpDeps(),
      apiKeyId: keyId,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
      verdictAlternativesIndex: async () => index,
      verdictAlternativesGate: { isConfirmed: () => true, request: () => {} },
    };
    const seller = await checkSeller(deps, { url: URL, method: "GET" });
    assert.equal(seller.recommendation, "BLOCK");
    assert.deepEqual((seller.alternatives ?? []).map((a) => a.resourceUrl), [keptUrl]);
    __setCheckSellerCacheForTests(null);
  });

  test("keyed routes: the caller's key is awaited only when a wallet is on a list, and a listed wallet is never answered without it", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { NextRequest } = await import("next/server");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache"
    );
    const { handleKeylessCheckRoute, setResolveApiKeyAttemptOverrideForTest } = await import("@/lib/api/keyless-check-route");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    type Attempt = import("@/lib/keyless-daily/gate").ApiKeyAttempt;
    const OTHER_KEY = "33333333-3333-4333-8333-333333333333";
    const OTHER_OWNER = "44444444-4444-4444-8444-444444444444";
    const db = getDb()!;
    const { sql } = await import("drizzle-orm");
    const valid: Attempt = { kind: "valid", ctx: { apiKeyId: BATCH_KEY_ID, ownerId: BATCH_OWNER, plan: "pro" } };
    const unread: Attempt = { kind: "unavailable", storeUnread: true };
    const throttled: Attempt = { kind: "unavailable", storeUnread: false };
    const SLOW_MS = 1500;
    let ip = 0;
    const ask = async (mouth: "check" | "presign", listedBy: string | null | "nobody", attempt: Attempt, slow = false) => {
      await seedListing(db);
      await seedBatchKey(db);
      await db.execute(sql`DELETE FROM api_keys WHERE id = ${OTHER_KEY}::uuid`);
      await db.execute(sql`DELETE FROM accounts WHERE id = ${OTHER_OWNER}::uuid`);
      await db.insert(schema.accounts).values({ id: OTHER_OWNER, email: "other@example.com", plan: "pro" });
      await db.insert(schema.apiKeys).values({ id: OTHER_KEY, userId: OTHER_OWNER, keyHash: "other-hash", plan: "pro", ownerRelation: "external" });
      if (listedBy !== "nobody") {
        await db.insert(schema.customerLists).values({ apiKeyId: listedBy, wallet: PAY, listType: "blacklist" });
      }
      invalidateDecisionCache();
      __resetCheckSellerLatencyHelpersForTests();
      __setCheckSellerCacheForTests(passthroughCache);
      setAfterResponseSchedulerForTest(() => {});
      setResolveApiKeyAttemptOverrideForTest(async () => {
        if (slow) await new Promise((r) => setTimeout(r, SLOW_MS));
        return attempt;
      });
      const headers = {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${++ip}`,
        authorization: "Bearer vouch_live_test",
      };
      try {
        const started = performance.now();
        const res =
          mouth === "check"
            ? await handleKeylessCheckRoute(
                new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`, { headers }),
                "rest:check",
              )
            : await handleKeylessCheckRoute(
                new NextRequest("https://vet402.com/api/v1/check/presign", {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    url: URL,
                    challenge: {
                      x402Version: 1,
                      accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "1000", resource: URL, payTo: PAY, asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }],
                    },
                  }),
                }),
                "rest:presign",
                (r, deps) => handlePresign(r, deps),
              );
        const waitedMs = performance.now() - started;
        const body = (await res.json()) as { recommendation?: string; reason_codes?: string[] };
        return { status: res.status, blocked: body.recommendation === "BLOCK" && body.reason_codes?.includes("operator_blacklist") === true, waitedMs };
      } finally {
        setResolveApiKeyAttemptOverrideForTest(null);
        setAfterResponseSchedulerForTest(null);
        __setCheckSellerCacheForTests(null);
      }
    };
    for (const mouth of ["check", "presign"] as const) {
      const rows: Array<[string, string | null, Attempt, number, boolean]> = [
        ["own list", BATCH_KEY_ID, valid, 200, true],
        ["another account's list", OTHER_KEY, valid, 200, false],
        ["operator list", null, valid, 200, true],
        ["operator list, wrong key", null, { kind: "rejected", error: new Response(null, { status: 401 }) }, 200, true],
        ["own list, key store unread", BATCH_KEY_ID, unread, 503, false],
        ["nobody's list, key store unread", "nobody", unread, 200, false],
        ["a list, caller throttled for wrong keys", OTHER_KEY, throttled, 200, false],
      ];
      for (const [name, listedBy, attempt, status, blocked] of rows) {
        const got = await ask(mouth, listedBy, attempt);
        assert.equal(got.status, status, `${mouth}: ${name}`);
        assert.equal(got.blocked, blocked, `${mouth}: ${name}`);
      }
    }
    const free = await ask("presign", "nobody", valid, true);
    assert.equal(free.status, 200);
    assert.ok(free.waitedMs < SLOW_MS, `no list row, yet waited ${free.waitedMs}ms for the key`);
    const listed = await ask("presign", BATCH_KEY_ID, valid, true);
    assert.equal(listed.blocked, true, "a slow key lookup still ends in the caller's own BLOCK");
  });

  test("the list table cannot be read: no answer that says nobody lists the wallet", async () => {
    const { anyManualListRow } = await import("@/lib/db/customer-lists");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`ALTER TABLE customer_lists RENAME COLUMN wallet TO wallet_away`);
    try {
      await assert.rejects(() => anyManualListRow([PAY]), /manual_list_unavailable/);
    } finally {
      await db.execute(sql`ALTER TABLE customer_lists RENAME COLUMN wallet_away TO wallet`);
    }
  });

  test("wrong keys sent until the limiter answers 429 do not count as an unread key store", async () => {
    const { resolveApiKeyAttempt } = await import("@/lib/keyless-daily/gate");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE ip_rate_limits`);
    const wrong = () =>
      resolveApiKeyAttempt(
        new Request("https://vet402.com/api/v1/check", {
          headers: { "x-forwarded-for": "198.51.100.250", authorization: "Bearer vouch_live_wrong" },
        }),
      );
    let last = await wrong();
    assert.equal(last.kind, "rejected");
    for (let i = 0; i < 200 && last.kind === "rejected"; i++) last = await wrong();
    assert.deepEqual(last, { kind: "unavailable", storeUnread: false });
  });

  test("mcp route: a listed wallet gets no verdict while the key store cannot be read", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { POST } = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");
    const ask = async () =>
      POST(
        new NextRequest("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-real-ip": "203.0.113.91",
            "mcp-protocol-version": "2025-06-18",
            authorization: "Bearer vouch_live_test",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "check_x402_seller", arguments: { url: URL, method: "GET" } } }),
        }),
      );
    await seedListing(db);
    await seedBatchKey(db);
    await db.insert(schema.customerLists).values({ apiKeyId: BATCH_KEY_ID, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    // 鍵の表だけを読めなくする（名簿の表は読める）。
    await db.execute(sql`ALTER TABLE api_keys RENAME COLUMN key_hash TO key_hash_away`);
    try {
      const listed = await ask();
      assert.doesNotMatch(await listed.text(), /"recommendation"/);
      await db.execute(sql`DELETE FROM customer_lists`);
      invalidateDecisionCache();
      const free = await ask();
      assert.equal(free.status, 200);
      assert.match(await free.text(), /recommendation/);
    } finally {
      await db.execute(sql`ALTER TABLE api_keys RENAME COLUMN key_hash_away TO key_hash`);
    }
  });
}
