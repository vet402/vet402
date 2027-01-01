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
import { rowsOf } from "@/lib/settlements/upsert";
import { BODY_HEAD_CHARS } from "@/lib/observatory/l2-check";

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

  test("購入の影は loadCatalogSiblingDeclaredSchema の断片で同じ resource_key の目録を読む", async () => {
    const { CATALOG_SIBLING_WHERE_SQL, loadCatalogSiblingDeclaredSchema } = await import(
      "@/lib/observatory/catalog-sibling-l2"
    );
    assert.match(CATALOG_SIBLING_WHERE_SQL, /s2\.resource_key = e\.resource_key/);
    assert.doesNotMatch(CATALOG_SIBLING_WHERE_SQL, /resource_id IS DISTINCT FROM/);
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const key = `https://example.test/stock-quote-${Date.now()}`;
    const catalogId = "11111111-1111-4111-8111-111111111111";
    const retestId = "22222222-2222-4222-8222-222222222222";
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id IN (${catalogId}::uuid, ${retestId}::uuid)`);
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
    assert.ok(await loadCatalogSiblingDeclaredSchema(db, retestId));
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
  });

  const decideAt = new Date("2027-01-06T00:00:00.000Z");

  async function decideCatalog(catalogEpId: string) {
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const loaded = await loadSellerFacts(catalogEpId, { includeSiblingPurchases: true, decisionAt: decideAt });
    assert.ok(loaded);
    return {
      loaded,
      d: decidePayer(loaded.facts, {
        l1NotCounted: loaded.l1NotCounted,
        l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
        l1Timeline: loaded.l1Timeline,
        now: decideAt,
      }),
    };
  }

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

    const { loaded, d } = await decideCatalog(catalogEp.id);
    assert.equal(loaded.facts.l2.status, "conform");
    assert.equal(d.recommendation, "ALLOW");

    t.after(async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (${catalogEp.id}::uuid, ${retestEp.id}::uuid)`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("見本と違うクエリの買い直し行は L2 に使わない", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const key = `https://zaptoll.test/x402/wrong-query-${Date.now()}`;
    const catalogUrl = key;
    const retestUrl = `${key}?tickers=MSFT%2CGOOGL`;

    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);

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
    const catHash = sha(STOCK_CATALOG);
    const l2Detail = {
      missing: [],
      declarationHash: sha(exOnly),
      responseHash: "rp",
      reason: null,
      liveOutputExample: { exampleHash: sha(exOnly) },
      catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
    };
    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: retestEp.id,
      attemptedAt: new Date(Date.now() - 2 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"d".repeat(64)}`,
      network: NETWORK,
      payTo: PAY,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: { contentType: "application/json", bodyHead: BODY, l2: l2Detail },
    } as never);

    const { loaded, d } = await decideCatalog(catalogEp.id);
    assert.notEqual(loaded.facts.l2.status, "conform");
    assert.equal(d.recommendation, "WARN");

    t.after(async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (${catalogEp.id}::uuid, ${retestEp.id}::uuid)`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("500 字 bodyHead で影なしは WARN、影 match ありは ALLOW", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { attachCatalogSiblingL2ToDetail } = await import("@/lib/observatory/catalog-sibling-l2");
    const db = getDb()!;

    const key = `https://zaptoll.test/x402/body-cap-${Date.now()}`;
    const catalogUrl = key;
    const retestUrl = `${key}?tickers=NVDA%2CAAPL`;
    const padBody = JSON.stringify({ symbol: "NVDA", price: 120, pad: "x".repeat(BODY_HEAD_CHARS) });
    assert.ok(padBody.length > BODY_HEAD_CHARS);
    const truncatedHead = padBody.slice(0, BODY_HEAD_CHARS);

    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);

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

    const mkRetest = async () => {
      const [retestEp] = await db
        .insert(schemaMod.x402Endpoints)
        .values({
          resourceKey: key,
          resourceUrl: retestUrl,
          canonicalUrl: retestUrl,
          resourceId: createHash("sha256").update(`${retestUrl}-${Date.now()}`).digest("hex"),
          source: "seller_retest_request",
          method: "GET",
          network: NETWORK,
          payTo: PAY,
          status: "active",
        } as never)
        .returning();
      return retestEp;
    };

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

    const retestLegacy = await mkRetest();
    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: retestLegacy.id,
      attemptedAt: new Date(Date.now() - 3 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"e".repeat(64)}`,
      network: NETWORK,
      payTo: PAY,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: { contentType: "application/json", bodyHead: truncatedHead, l2: l2Base },
    } as never);

    const { d: dLegacy } = await decideCatalog(catalogEp.id);
    assert.equal(dLegacy.recommendation, "WARN");

    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id = ${retestLegacy.id}::uuid`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${retestLegacy.id}::uuid`);

    const retestShadow = await mkRetest();
    const l2WithShadow = (await attachCatalogSiblingL2ToDetail(
      db,
      retestShadow.id,
      BODY,
      "application/json",
      null,
      l2Base,
      { declaredSchema: null, liveOutputExample: exOnly, liveOutputSchema: null },
    )) as Record<string, unknown>;
    assert.equal((l2WithShadow.catalogSibling as { status?: string })?.status, "match");

    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: retestShadow.id,
      attemptedAt: new Date(Date.now() - 2 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"f".repeat(64)}`,
      network: NETWORK,
      payTo: PAY,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: {
        contentType: "application/json",
        bodyHead: truncatedHead,
        l2: l2WithShadow,
      },
    } as never);

    const { loaded, d } = await decideCatalog(catalogEp.id);
    assert.equal(loaded.facts.l2.status, "conform");
    assert.equal(d.recommendation, "ALLOW");

    t.after(async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  async function seedShadowMatchPair(key: string, over: { payTo?: string; network?: string; retestMethod?: string } = {}) {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { attachCatalogSiblingL2ToDetail } = await import("@/lib/observatory/catalog-sibling-l2");
    const db = getDb()!;
    const catalogUrl = key;
    const retestUrl = `${key}?tickers=NVDA%2CAAPL`;
  await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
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
        method: over.retestMethod ?? "GET",
        network: over.network ?? NETWORK,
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
    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: retestEp.id,
      attemptedAt: new Date(Date.now() - 2 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${String(key.length).padStart(64, "a")}`,
      network: over.network ?? NETWORK,
      payTo: over.payTo ?? PAY,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: { contentType: "application/json", bodyHead: BODY, l2: l2Detail },
    } as never);
    return { db, key, catalogEp, retestEp };
  }

  test("見本購入の pay_to が違えば L2 に使わない", async (t) => {
    const key = `https://zaptoll.test/x402/payto-mismatch-${Date.now()}`;
    const { db, catalogEp } = await seedShadowMatchPair(key, { payTo: "0xdef" });
    const { d } = await decideCatalog(catalogEp.id);
    assert.equal(d.recommendation, "WARN");
    assert.notEqual(d.reason_codes.includes("l2_conform"), true);
    t.after(async () => {
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("見本購入の network が違えば L2 に使わない", async (t) => {
    const key = `https://zaptoll.test/x402/net-mismatch-${Date.now()}`;
    const { db, catalogEp } = await seedShadowMatchPair(key, { network: "eip155:1" });
    const { d } = await decideCatalog(catalogEp.id);
    assert.equal(d.recommendation, "WARN");
    t.after(async () => {
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("見本 endpoint の method が違えば L2 に使わない", async (t) => {
    const key = `https://zaptoll.test/x402/method-mismatch-${Date.now()}`;
    const { db, catalogEp } = await seedShadowMatchPair(key, { retestMethod: "POST" });
    const { d } = await decideCatalog(catalogEp.id);
    assert.equal(d.recommendation, "WARN");
    t.after(async () => {
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id IN (SELECT id FROM x402_endpoints WHERE resource_key = ${key})`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${key}`);
    });
  });

  test("例クエリ候補 SQL が購入表で Seq Scan にならない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { purchaseSiblingRowScopeSql } = await import("@/lib/decision/l1-window-purchases");
    const db = getDb()!;
    const scope = {
      ownEndpointId: "11111111-1111-4111-8111-111111111111",
      resourceIdSiblingIds: [],
      crossNetworkSiblingIds: [],
      exampleQuerySiblingIds: ["22222222-2222-4222-8222-222222222222"],
      listingNetwork: NETWORK,
      listingPayTo: PAY,
      l2ExampleQuerySibling: true,
    };
    const where = purchaseSiblingRowScopeSql("p", scope);
    const plan = rowsOf(
      await db.execute(sql`EXPLAIN (FORMAT TEXT) SELECT 1 FROM x402_l1_purchases p WHERE ${where} LIMIT 1`),
    )
      .map((r) => String((r as { "QUERY PLAN"?: string })["QUERY PLAN"] ?? ""))
      .join("\n");
    assert.match(plan, /Index (Only )?Scan/i);
    assert.doesNotMatch(plan, /Seq Scan on x402_l1_purchases/i);
  });

  test.after(() => {
    if (prevFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prevFlag;
  });
}