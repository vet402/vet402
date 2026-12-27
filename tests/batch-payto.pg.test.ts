// batch: 要素の支払い先を名簿に当てる（TEST_DATABASE_URL）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

if (!TEST_DB) {
  test("batch-payto pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const CATALOG_PAY = "0x00000000000000000000000000000000000000c1";
  const OTHER_PAY = "0x00000000000000000000000000000000000000e1";
  const BLOCK_PAY = "0x0000000000000000000000000000000000000abc";
  const URL = "https://batch-payto.example/seller";
  const NOT_LISTED = "https://batch-payto.example/unlisted";

  const KEY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const OTHER_KEY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const OWNER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const OTHER_OWNER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  const passthroughCache = ((fn: () => Promise<unknown>) => async () => fn()) as NonNullable<
    Parameters<typeof import("@/lib/api/check-seller-cache").__setCheckSellerCacheForTests>[0]
  >;

  async function seedCatalog(
    db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>,
    url: string,
    payTo: string,
  ) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, x402_l1_purchases RESTART IDENTITY CASCADE`);
    const rid = resourceId("GET", url);
    const inserted = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `GET ${url}`,
        resourceUrl: url,
        method: "GET",
        network: "eip155:8453",
        payTo,
        payeeId: `eip155:8453:${payTo}`,
        priceAmount: "1000",
        status: "active",
        canonicalUrl: url,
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
      asset: ASSET,
      payTo,
      amountUnits: "1000",
      spentUnits: "1000",
      latencyMs: 100,
      l2Schema: "no_declaration",
    });
  }

  async function seedKeys(db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>) {
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    await db.execute(
      sql`DELETE FROM api_keys WHERE id IN (${KEY_ID}::uuid, ${OTHER_KEY}::uuid) OR user_id IN (${OWNER}::uuid, ${OTHER_OWNER}::uuid)`,
    );
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${OWNER}::uuid, ${OTHER_OWNER}::uuid)`);
    await db.insert(schema.accounts).values([
      { id: OWNER, email: "bp@example.com", plan: "pro" },
      { id: OTHER_OWNER, email: "bp2@example.com", plan: "pro" },
    ]);
    await db.insert(schema.apiKeys).values([
      { id: KEY_ID, userId: OWNER, keyHash: "bp-hash", plan: "pro", ownerRelation: "external" },
      { id: OTHER_KEY, userId: OTHER_OWNER, keyHash: "bp2-hash", plan: "pro", ownerRelation: "external" },
    ]);
  }

  async function batchJson(
    deps: import("@/lib/mcp/check-seller-deps").CheckSellerDeps,
    items: unknown[],
    apiKeyId = KEY_ID,
  ) {
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const res = await handleCheckBatch(
      new Request("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      }),
      { apiKeyId, plan: "pro" },
      deps,
    );
    assert.equal(res.status, 200);
    return (await res.json()) as { items: Array<Record<string, unknown>> };
  }

  test("listed seller wallet on batch item still BLOCKs", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    await seedCatalog(db, URL, CATALOG_PAY);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: CATALOG_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const batch = await batchJson(deps, [{ url: URL }]);
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.ok((batch.items[0]?.reason_codes as string[]).includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("element pay_to on list BLOCKs when catalog pay differs", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    await seedCatalog(db, URL, CATALOG_PAY);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const accept = {
      scheme: "exact",
      network: "eip155:8453",
      pay_to: BLOCK_PAY,
      asset: ASSET,
      amount: "1000",
    };
    const batch = await batchJson(deps, [{ url: URL, payment_requirements: accept }]);
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.ok((batch.items[0]?.reason_codes as string[]).includes("operator_blacklist"));

    const presign = await handlePresign(
      new Request("https://vet402.com/api/v1/check/presign?network=base", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challenge: { x402Version: 2, resource: { url: URL }, accepts: [accept] },
          url: URL,
          method: "GET",
        }),
      }),
      deps,
    );
    const pre = (await presign.json()) as { recommendation: string; reason_codes: string[] };
    assert.equal(presign.status, 200, JSON.stringify(pre));
    assert.equal(pre.recommendation, "BLOCK");
    assert.ok(pre.reason_codes.includes("operator_blacklist"));
    __setCheckSellerCacheForTests(null);
  });

  test("not-in-catalog pay_to on caller list BLOCKs like presign", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handlePresign } = await import("@/lib/api/presign-handler");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const accept = { scheme: "exact", network: "eip155:8453", pay_to: BLOCK_PAY, asset: ASSET, amount: "1000" };
    const batch = await batchJson(deps, [{ url: NOT_LISTED, payment_requirements: accept }]);
    assert.equal(batch.items[0]?.not_in_catalog, true);
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.ok((batch.items[0]?.reason_codes as string[]).includes("operator_blacklist"));

    const presign = (await (
      await handlePresign(
        new Request("https://vet402.com/api/v1/check/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challenge: { x402Version: 2, resource: { url: NOT_LISTED }, accepts: [accept] },
            url: NOT_LISTED,
            method: "GET",
          }),
        }),
        deps,
      )
    ).json()) as { recommendation: string; reason_codes: string[]; not_in_catalog: boolean };
    assert.equal(presign.not_in_catalog, true);
    assert.equal(presign.recommendation, "BLOCK");
    assert.equal(presign.reason_codes[0], "operator_blacklist");
  });

  test("not-in-catalog without listed pay_to stays not_in_catalog", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const batch = await batchJson(deps, [
      {
        url: NOT_LISTED,
        payment_requirements: {
          scheme: "exact",
          network: "eip155:8453",
          pay_to: OTHER_PAY,
          asset: ASSET,
          amount: "1000",
        },
      },
    ]);
    assert.equal(batch.items[0]?.not_in_catalog, true);
    assert.equal(batch.items[0]?.recommendation, null);
  });

  test("same url two pay_to values: only listed element BLOCKs", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    await seedCatalog(db, URL, CATALOG_PAY);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const mk = (pay_to: string) => ({
      url: URL,
      payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to, asset: ASSET, amount: "1000" },
    });
    const batch = await batchJson(deps, [mk(BLOCK_PAY), mk(OTHER_PAY)]);
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
    assert.notEqual(batch.items[1]?.recommendation, "BLOCK");
    __setCheckSellerCacheForTests(null);
  });

  test("pay_to checksum casing still BLOCKs on list", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    const lower = BLOCK_PAY.toLowerCase();
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: lower, listType: "blacklist" });
    invalidateDecisionCache();
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const mixed =
      BLOCK_PAY.slice(0, 2) +
      BLOCK_PAY
        .slice(2)
        .split("")
        .map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c))
        .join("");
    const batch = await batchJson(deps, [
      {
        url: NOT_LISTED,
        payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to: mixed, asset: ASSET, amount: "1000" },
      },
    ]);
    assert.equal(batch.items[0]?.recommendation, "BLOCK");
  });

  test("non-0x pay_to is not manual-list checked", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const solPay = "GqSs5L9aPWGJwyRQe35YKQaWMDPh3R1dMqfSEPhSgkM";
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: solPay, listType: "blacklist" });
    invalidateDecisionCache();
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const batch = await batchJson(deps, [
      {
        url: NOT_LISTED,
        payment_requirements: {
          scheme: "exact",
          network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
          pay_to: solPay,
          asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          amount: "1000",
        },
      },
    ]);
    assert.equal(batch.items[0]?.not_in_catalog, true);
    assert.notEqual(batch.items[0]?.recommendation, "BLOCK");
  });

  test("other api key list does not block element pay_to", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: OTHER_KEY, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    const deps = {
      ...mcpDeps(),
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
    };
    const batch = await batchJson(deps, [
      {
        url: NOT_LISTED,
        payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to: BLOCK_PAY, asset: ASSET, amount: "1000" },
      },
    ]);
    assert.equal(batch.items[0]?.not_in_catalog, true);
    assert.equal(batch.items[0]?.recommendation, null);
  });

  test("manual list read failure with pay_to yields temporarily_unavailable on that element", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    invalidateDecisionCache();
    const { ManualListLookupSession: MLS } = await import("@/lib/decision/manual-list-enforce");
    const unreadableOrig = MLS.prototype.ensurePolicies;
    MLS.prototype.ensurePolicies = async function () {
      throw new Error("batch-payto-unreadable");
    };
    try {
      const deps = {
        ...mcpDeps(),
        apiKeyId: KEY_ID,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      };
      const batch = await batchJson(deps, [
        {
          url: NOT_LISTED,
          payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to: BLOCK_PAY, asset: ASSET, amount: "1000" },
        },
      ]);
      assert.equal(batch.items[0]?.error, "temporarily_unavailable");
    } finally {
      MLS.prototype.ensurePolicies = unreadableOrig;
    }
  });

  test("manual list unreadable: only pay_to element is temporarily_unavailable", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists RESTART IDENTITY CASCADE`);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    const { ManualListLookupSession: MLS } = await import("@/lib/decision/manual-list-enforce");
    const unreadableOrig = MLS.prototype.ensurePolicies;
    MLS.prototype.ensurePolicies = async function () {
      throw new Error("batch-payto-unreadable");
    };
    try {
      const deps = {
        ...mcpDeps(),
        apiKeyId: KEY_ID,
        manualListSession: new ManualListLookupSession(),
        captureUsageNetwork: () => {},
      };
      const batch = await batchJson(deps, [
        {
          url: NOT_LISTED,
          payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to: BLOCK_PAY, asset: ASSET, amount: "1000" },
        },
        { url: NOT_LISTED, network: "eip155:8453" },
      ]);
      assert.equal(batch.items[0]?.error, "temporarily_unavailable");
      assert.equal(batch.items[1]?.not_in_catalog, true);
      assert.equal(batch.items[1]?.recommendation, null);
      assert.equal("error" in (batch.items[1] ?? {}), false);
    } finally {
      MLS.prototype.ensurePolicies = unreadableOrig;
    }
  });

  test("element pay_to list redecide failure stays on that index only", async () => {
    const db = (await import("@/lib/db/client")).getDb()!;
    const schema = await import("@/lib/db/schema");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
      "@/lib/api/check-seller-cache",
    );
    await seedCatalog(db, URL, CATALOG_PAY);
    await seedKeys(db);
    await db.insert(schema.customerLists).values({ apiKeyId: KEY_ID, wallet: BLOCK_PAY, listType: "blacklist" });
    invalidateDecisionCache();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache);
    const baseDeps = mcpDeps();
    const deps = {
      ...baseDeps,
      apiKeyId: KEY_ID,
      manualListSession: new ManualListLookupSession(),
      captureUsageNetwork: () => {},
      decide: async (req: Parameters<typeof baseDeps.decide>[0]) => {
        if (req.operatorBlacklist === true) throw new Error("batch-payto-bundle-fail");
        return baseDeps.decide(req);
      },
    };
    try {
      const mk = (pay_to: string) => ({
        url: URL,
        payment_requirements: { scheme: "exact", network: "eip155:8453", pay_to, asset: ASSET, amount: "1000" },
      });
      const batch = await batchJson(deps, [mk(BLOCK_PAY), mk(OTHER_PAY)]);
      assert.equal(batch.items[0]?.error, "temporarily_unavailable");
      assert.notEqual(batch.items[1]?.recommendation, "BLOCK");
      assert.equal("error" in (batch.items[1] ?? {}), false);
    } finally {
      __setCheckSellerCacheForTests(null);
    }
  });
}