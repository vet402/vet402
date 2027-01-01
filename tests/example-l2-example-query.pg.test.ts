// ============================================================
// 2027-01-05.1: 目録と例クエリの測り直し行（resource_id 別）の L2 統合。
//
// Run (1 本ずつ):
//   timeout 300 env TEST_DATABASE_URL=postgres://localhost/cur_exl2 \
//     npx tsx --test --test-force-exit --test-concurrency=1 tests/example-l2-example-query.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const NETWORK = "eip155:8453";
const PAY = "0xabc";
const FLAG = "DECISION_RETEST_EXAMPLE_QUERY";

const STOCK_CATALOG = {
  properties: {
    output: {
      properties: {
        example: {
          type: "object",
          required: ["symbol", "price"],
          properties: { symbol: { type: "string" }, price: { type: "number" } },
        },
      },
    },
  },
};

const BODY = JSON.stringify({ symbol: "NVDA", price: 120 });
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v), "utf8").digest("hex");

if (!TEST_DB) {
  test("example l2 example query (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const prevFlag = process.env[FLAG];
  process.env[FLAG] = "true";

  test("loadRetestExampleCatalogDeclaredSchema EXPLAIN が Seq Scan でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { RETEST_EXAMPLE_CATALOG_WHERE_SQL } = await import("@/lib/observatory/catalog-sibling-l2");
    const db = getDb()!;
    const key = `https://example.test/stock-quote-${Date.now()}`;
    const catalogId = "11111111-1111-4111-8111-111111111111";
    const retestId = "22222222-2222-4222-8222-222222222222";
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    await db.execute(sql`
      INSERT INTO x402_endpoints (id, resource_key, resource_id, resource_url, canonical_url, source, method, network, pay_to, price_amount, status, declared_schema, declared_input, first_seen_at)
      VALUES
        (${catalogId}::uuid, ${key}, ${"a".repeat(64)}, ${key}, ${key}, 'cdp_bazaar', 'GET', ${NETWORK}, ${PAY}, '1000', 'active',
         ${JSON.stringify(STOCK_CATALOG)}::jsonb,
         ${JSON.stringify({ query: "declared", body: "empty", queryParams: { tickers: "NVDA,AAPL" } })}::jsonb,
         '2027-01-01T00:00:00Z'::timestamptz),
        (${retestId}::uuid, ${key}, ${"b".repeat(64)}, ${key + "?tickers=NVDA%2CAAPL"}, ${key + "?tickers=NVDA%2CAAPL"},
         'seller_retest_request', 'GET', ${NETWORK}, ${PAY}, '1000', 'active', NULL, NULL, '2027-01-02T00:00:00Z'::timestamptz)
    `);
  const plan = await db.execute(sql`
      EXPLAIN (FORMAT JSON)
      SELECT coalesce(s.canonical_url, s.resource_url)
      FROM x402_endpoints e
      JOIN x402_endpoints s ON ${sql.raw(RETEST_EXAMPLE_CATALOG_WHERE_SQL)}
      WHERE e.id = ${retestId}::uuid
    `);
    const json = (Array.isArray(plan) ? plan : (plan as { rows?: unknown[] }).rows)?.[0] as { "QUERY PLAN"?: unknown };
    const planText = JSON.stringify(json?.["QUERY PLAN"] ?? json);
    assert.match(planText, /Index|Bitmap/i, planText);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
  });

  test("購入 → attachCatalogSibling → loadSellerFacts decide が ALLOW", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { attachCatalogSiblingL2ToDetail } = await import("@/lib/observatory/catalog-sibling-l2");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const db = getDb()!;

    const key = `https://zaptoll.test/x402/stock-quote-${Date.now()}`;
    const catalogUrl = key;
    const retestUrl = `${key}?tickers=NVDA%2CAAPL`;

    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);

    const [catalogEp] = await db
      .insert(schemaMod.x402Endpoints)
      .values({
        resourceKey: key,
        resourceUrl: catalogUrl,
        canonicalUrl: catalogUrl,
        resourceId: createHash("sha256").update(catalogUrl).digest("hex"),
        source: "cdp_bazaar",
        method: "GET",
        network: NETWORK,
        payTo: PAY,
        declaredSchema: STOCK_CATALOG,
        declaredInput: { query: "declared", body: "empty", queryParams: { tickers: "NVDA,AAPL" } },
        status: "active",
      } as never)
      .returning();
    const [retestEp] = await db
      .insert(schemaMod.x402Endpoints)
      .values({
        resourceKey: key,
        resourceUrl: retestUrl,
        canonicalUrl: retestUrl,
        resourceId: createHash("sha256").update(retestUrl).digest("hex"),
        source: "seller_retest_request",
        method: "GET",
        network: NETWORK,
        payTo: PAY,
        status: "active",
      } as never)
      .returning();

    for (const hr of [1, 3]) {
      await db.insert(schemaMod.x402L0Probes).values({
        endpointId: catalogEp.id,
        probedAt: new Date(Date.now() - hr * 3_600_000),
        verdict: "pass",
        method: "GET",
        dialect: "x402v2",
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: true,
        priceConsistent: true,
        metadataConsistent: true,
      } as never);
    }

    const exOnly = { symbol: "NVDA", price: 120 };
    const l2Base = {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "rp",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
    };
    const l2Detail = (await attachCatalogSiblingL2ToDetail(
      db,
      retestEp.id,
      BODY,
      "application/json",
      null,
      l2Base,
      { declaredSchema: null, liveOutputExample: exOnly, liveOutputSchema: null },
    )) as Record<string, unknown>;

    assert.equal((l2Detail.catalogSibling as { status?: string })?.status, "match");

    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: retestEp.id,
      attemptedAt: new Date(Date.now() - 2 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"c".repeat(64)}`,
      network: NETWORK,
      payTo: PAY,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: { contentType: "application/json", bodyHead: BODY, l2: l2Detail },
    } as never);

    const at = new Date("2027-01-06T00:00:00.000Z");
    const loaded = await loadSellerFacts(catalogEp.id, { includeSiblingPurchases: true, decisionAt: at });
    assert.ok(loaded);
    const d = decidePayer(loaded.facts, {
      l1NotCounted: loaded.l1NotCounted,
      l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
      l1Timeline: loaded.l1Timeline,
      now: at,
    });
    assert.equal(loaded.facts.l2.status, "conform");
    assert.equal(d.recommendation, "ALLOW");

    t.after(async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (${catalogEp.id}::uuid, ${retestEp.id}::uuid)`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("pay_to が違う例クエリ候補は使わない", async () => {
    const { pickRetestExampleCatalogDeclaredSchema, SELLER_RETEST_REQUEST_SOURCE } = await import(
      "@/lib/decision/retest-example-query"
    );
    const listing = {
      canonicalUrl: "https://ex.example/q",
      method: "GET",
      network: NETWORK,
      payTo: PAY,
      declaredInput: { queryParams: { tickers: "NVDA" } },
      declaredSchema: STOCK_CATALOG,
    };
    const retest = {
      source: SELLER_RETEST_REQUEST_SOURCE,
      canonicalUrl: "https://ex.example/q?tickers=NVDA",
      method: "GET",
      network: NETWORK,
      payTo: "0xdef",
    };
    assert.equal(pickRetestExampleCatalogDeclaredSchema([listing], retest), null);
  });

  test.after(() => {
    if (prevFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prevFlag;
  });
}