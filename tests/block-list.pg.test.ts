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
    const listSession = new ManualListLookupSession();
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
}