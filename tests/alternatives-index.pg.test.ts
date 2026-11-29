// ============================================================
// F19: the alternatives index read against a real Postgres (2026-11-29).
// The first release asked x402_l0_probes for columns it does not have, so the
// index never built in production and every answer was []. This runs the real
// SQL once.
//
// Run: TEST_DATABASE_URL=postgres://... npx tsx --test --test-force-exit --test-concurrency=1 tests/alternatives-index.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("alternatives index read (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("alternatives index: real SQL builds delivered ALLOW rows and leaves out sellers with no delivery", async () => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { canonicalUrl, endpointHash, resourceId } = await import("@/lib/ids/canonical");
    const { CATALOG_SOURCE } = await import("@/lib/observatory/catalog-source");
    const { readVerdictAlternativesIndex } = await import("@/lib/alternatives/index-read");
    const { declarationHashOfStored } = await import("@/lib/alternatives/match");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, x402_l0_probes`);
    const now = Date.now();
    const daysAgo = (d: number) => new Date(now - d * 86_400_000);
    const PAY_TO = "0x7777777777777777777777777777777777777777";

    const mkEp = async (url: string, declaredSchema: unknown = null) => {
      const c = canonicalUrl(url)!;
      const u = new URL(c.url);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `${u.host}${u.pathname}`.toLowerCase(),
          resourceUrl: url,
          canonicalUrl: c.url,
          resourceId: resourceId("GET", c.url),
          endpointHash: endpointHash(c.url),
          source: CATALOG_SOURCE,
          method: "GET",
          network: "eip155:8453",
          payTo: PAY_TO,
          priceAmount: "7000",
          status: "active",
          payeeId: `eip155:8453:${PAY_TO}`,
          lastSeenAt: daysAgo(0),
          ...(declaredSchema ? { declaredSchema } : {}),
        })
        .returning();
      return ep.id;
    };
    let seq = 0;
    const mkPurchase = async (endpointId: string, o: { http: number; payload: boolean; at: Date }) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: o.at,
        status: "settled",
        network: "eip155:8453",
        httpStatusPaid: o.http,
        payloadNonEmpty: o.payload,
        authNonce: `0x${(++seq).toString(16).padStart(64, "0")}`,
        payer: "0x8888888888888888888888888888888888888888",
        payTo: PAY_TO,
        txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
        amountUnits: "7000",
        spentUnits: "7000",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      });
    };
    const mkProbe = async (endpointId: string, at: Date) => {
      await db.insert(schema.x402L0Probes).values({
        endpointId,
        probedAt: at,
        method: "GET",
        verdict: "pass",
        dialect: "v2",
        priceConsistent: true,
        metadataConsistent: true,
      });
    };

    const good = await mkEp("https://alt-good.example/weather");
    await mkPurchase(good, { http: 200, payload: true, at: daysAgo(2) });
    await mkProbe(good, daysAgo(1));
    await mkProbe(good, daysAgo(0));

    const declared = { type: "object", properties: { input: { properties: { queryParams: { required: ["city"] } } } } };
    const withSchema = await mkEp("https://alt-schema.example/forecast", declared);
    await mkPurchase(withSchema, { http: 200, payload: true, at: daysAgo(3) });
    await mkProbe(withSchema, daysAgo(0));

    const failed = await mkEp("https://alt-failed.example/weather");
    await mkPurchase(failed, { http: 500, payload: true, at: daysAgo(2) });
    await mkProbe(failed, daysAgo(0));

    const index = await readVerdictAlternativesIndex(db);
    const byId = new Map(index.rows.map((r) => [r.endpointId, r]));

    const g = byId.get(good);
    assert.ok(g, "a delivered seller with a passing probe is in the index");
    assert.equal(g.recommendation, "ALLOW");
    assert.equal(g.deliveredCount, 1);
    assert.equal(g.host, "alt-good.example");

    assert.equal(byId.has(failed), false, "a seller with no delivery stays out");

    const s = byId.get(withSchema);
    if (s) assert.equal(s.schemaHash, declarationHashOfStored(declared));
    for (const r of index.rows) assert.ok(r.deliveredCount >= 1);
  });
}
