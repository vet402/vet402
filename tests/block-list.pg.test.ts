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

  test("keyless check: global blacklist returns BLOCK", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { __resetCheckSellerLatencyHelpersForTests } = await import("@/lib/api/check-seller-cache");
    const db = getDb()!;
    await seedListing(db);
    await db.insert(schema.customerLists).values({
      apiKeyId: null,
      wallet: PAY,
      listType: "blacklist",
    });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();

    const out = await checkSeller(
      { ...mcpDeps(), captureUsageNetwork: () => {} },
      { url: URL, method: "GET" },
    );
    assert.equal(out.recommendation, "BLOCK");
    assert.ok(out.reason_codes.includes("operator_blacklist"));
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
    __setCheckSellerCacheForTests(unstable_cache);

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
}