// ============================================================
// 2027-01-01.1: 兄弟目録 shadow の SQL と method 一致（twin-shape g2）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/cur_twin \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/catalog-sibling-shadow.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const RESOURCE = `https://example.test/v1/withdrawals-${Date.now()}`;
const NETWORK = "eip155:8453";
const PACKLENS_CATALOG = {
  properties: {
    output: {
      properties: {
        example: {
          type: "object",
          required: ["id", "status", "amount", "currency", "created_at"],
          properties: {
            id: { type: "string" },
            status: { type: "string" },
            amount: { type: "string" },
            currency: { type: "string" },
            created_at: { type: "string" },
          },
        },
      },
    },
  },
};

if (!TEST_DB) {
  test("catalog sibling shadow (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("loadCatalogSiblingDeclaredSchema SQL 断片", async () => {
    const { CATALOG_SIBLING_WHERE_SQL } = await import("@/lib/observatory/catalog-sibling-l2");
    const text = CATALOG_SIBLING_WHERE_SQL;
    assert.match(text, /s2\.resource_key = e\.resource_key/);
    assert.match(text, /lower\(coalesce\(s2\.method, 'GET'\)\) = lower\(coalesce\(e\.method, 'GET'\)\)/);
    assert.match(text, /s2\.network IS NOT DISTINCT FROM e\.network/);
    assert.match(text, /e\.network IS NOT NULL/);
    assert.match(text, /lower\(s2\.pay_to\)/);
    assert.match(text, /lower\(e\.pay_to\)/);
    assert.match(text, /s2\.status = 'active'/);
    assert.match(text, /s2\.id <> e\.id/);
  });

  test("loadCatalogSiblingDeclaredSchema: pay_to・network・method・active・測り直し除外", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadCatalogSiblingDeclaredSchema } = await import("@/lib/observatory/catalog-sibling-l2");
    const { SELLER_RETEST_REQUEST_SOURCE } = await import("@/lib/observatory/seller-retest-requests");
    const db = getDb()!;

    const paid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const catalog = "11111111-1111-4111-8111-111111111111";
    const payTo = "0xAbC";

    const wipe = async () => {
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key = ${RESOURCE}`);
    };
    t.after(wipe);
    await wipe();

    const ins = async (
      id: string,
      o: { method?: string; pay_to?: string; network?: string; status?: string; source?: string; schema?: unknown; lastSeen?: string },
    ) => {
      const url = `${RESOURCE}/${id.slice(0, 8)}`;
      await db.execute(sql`
        INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, source, method, network, pay_to, price_amount, status, declared_schema, last_seen_at)
        VALUES (${id}::uuid, ${RESOURCE}, ${url}, ${url}, ${o.source ?? "cdp_bazaar"}, ${o.method ?? "GET"}, ${o.network ?? NETWORK},
                ${o.pay_to ?? payTo}, '1000', ${o.status ?? "active"}, ${JSON.stringify(o.schema ?? null)}::jsonb,
                ${(o.lastSeen ?? "2027-01-01T10:00:00Z")}::timestamptz)`);
    };

    await ins(paid, { source: "pay_skills", schema: null });
    await ins(catalog, { pay_to: "0xabc", schema: PACKLENS_CATALOG, lastSeen: "2027-01-01T11:00:00Z" });

    assert.ok(await loadCatalogSiblingDeclaredSchema(db, paid));

    const variants: { id: string; label: string; patch: Parameters<typeof ins>[1] }[] = [
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000001", label: "pay_to", patch: { pay_to: "0xdef" } },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000002", label: "network", patch: { network: "eip155:1" } },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000003", label: "method", patch: { method: "POST" } },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000004", label: "disabled", patch: { status: "disabled" } },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000005", label: "retest", patch: { source: SELLER_RETEST_REQUEST_SOURCE } },
    ];
    for (const v of variants) {
      await ins(v.id, {
        ...v.patch,
        source: v.patch.source ?? `variant_${v.label}`,
        schema: PACKLENS_CATALOG,
        lastSeen: "2027-01-02T00:00:00Z",
      });
      assert.ok(await loadCatalogSiblingDeclaredSchema(db, paid), `正例は残る: ${v.label}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${v.id}::uuid`);
    }

    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${catalog}::uuid`);
    assert.equal(await loadCatalogSiblingDeclaredSchema(db, paid), null);

    await wipe();
  });

  test("POST の兄弟購入は GET の出品を ALLOW にしない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const rid = "d".repeat(64);
    const [getEp] = await db
      .insert(schemaMod.x402Endpoints)
      .values({
        resourceKey: RESOURCE,
        resourceUrl: RESOURCE,
        canonicalUrl: RESOURCE,
        resourceId: rid,
        source: "cdp_bazaar",
        method: "GET",
        network: NETWORK,
        payTo: "0xabc",
        declaredSchema: PACKLENS_CATALOG,
        status: "active",
      } as never)
      .returning();
    const [postEp] = await db
      .insert(schemaMod.x402Endpoints)
      .values({
        resourceKey: `${RESOURCE}/post`,
        resourceUrl: `${RESOURCE}/post`,
        canonicalUrl: `${RESOURCE}/post`,
        resourceId: "e".repeat(64), // resource_id は method を含むハッシュ。POST と GET は必ず別の番号
        source: "pay_skills",
        method: "POST",
        network: NETWORK,
        payTo: "0xabc",
        status: "active",
      } as never)
      .returning();

    for (const hr of [1, 3, 5]) {
      await db.insert(schemaMod.x402L0Probes).values({
        endpointId: getEp.id,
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

  const body = JSON.stringify({
      id: "w1",
      status: "ok",
      amount: "1",
      currency: "USDC",
      created_at: "2026-12-30T00:00:00Z",
    });
    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: postEp.id,
      attemptedAt: new Date(Date.now() - 2 * 3_600_000),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"a".repeat(64)}`,
      network: NETWORK,
      payTo: "0xabc",
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: {
        contentType: "application/json",
        bodyHead: body,
        l2: {
          missing: [],
          declarationHash: "h",
          responseHash: "r",
          catalogSibling: {
            declarationHash: "x",
            status: "match",
            missing: [],
          },
        },
      },
    } as never);

    const at = new Date("2027-01-01T13:00:00.000Z");
    const loaded = await loadSellerFacts(getEp.id, { includeSiblingPurchases: true, decisionAt: at });
    assert.ok(loaded);
    const d = decidePayer(loaded.facts, {
      l1NotCounted: loaded.l1NotCounted,
      l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
      l1Timeline: loaded.l1Timeline,
      now: at,
    });
    assert.equal(d.recommendation, "WARN");
    assert.ok(d.reason_codes.includes("l2_not_checked"));
  });

  test("own が no_declaration で買い直しが影 match → 2027-01-02.1 門の後 l2_not_checked が消える", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schemaMod = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const { catalogDeclarationHash } = await import("@/lib/observatory/l2-check");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    // 30 日の窓は DB の今の時刻で切るので、日付は今から数える（固定の日付だと後で窓から出る）
    const hoursBefore = (h: number) => new Date(Date.now() - h * 3_600_000);
    const rid = "c".repeat(64);
    const mainId = "cccccccc-cccc-4ccc-8ccc-000000000001";
    const sibId = "cccccccc-cccc-4ccc-8ccc-000000000002";
    const payTo = "0xabc";

    for (const [id, src] of [
      [mainId, "cdp_bazaar"],
      [sibId, "pay_skills"],
    ] as const) {
      await db.execute(sql`
        INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, resource_id, source, method, network, pay_to, price_amount, status, declared_schema, last_seen_at)
        VALUES (${id}::uuid, ${RESOURCE}, ${RESOURCE}, ${RESOURCE}, ${rid}, ${src}, 'GET', ${NETWORK}, ${payTo}, '1000', 'active',
                ${JSON.stringify(PACKLENS_CATALOG)}::jsonb, ${hoursBefore(1).toISOString()}::timestamptz)
      `);
    }

    // jsonb は鍵の並びを変えるので、購入の時と同じく DB から読んだ宣言でハッシュを作る
    const stored = (await db.execute(sql`SELECT declared_schema FROM x402_endpoints WHERE id = ${mainId}::uuid`)) as unknown as
      | { rows: { declared_schema: unknown }[] }
      | { declared_schema: unknown }[];
    const catHash = catalogDeclarationHash((Array.isArray(stored) ? stored : stored.rows)[0]!.declared_schema);
    assert.ok(catHash);

    for (const hour of [6, 9, 12]) {
      await db.insert(schemaMod.x402L0Probes).values({
        endpointId: mainId,
        probedAt: hoursBefore(hour),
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

    const body = JSON.stringify({
      id: "w1",
      status: "ok",
      amount: "1",
      currency: "USDC",
      created_at: "2026-12-30T00:00:00Z",
    });
    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: mainId,
      attemptedAt: hoursBefore(60 * 24),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"b".repeat(64)}`,
      network: NETWORK,
      payTo,
      amountUnits: "1000",
      l2Schema: "no_declaration",
      rawResponseMeta: { l2: { missing: [], declarationHash: null, responseHash: "r-old" } },
    } as never);

    await db.insert(schemaMod.x402L1Purchases).values({
      endpointId: sibId,
      attemptedAt: hoursBefore(2),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: `0x${"c".repeat(64)}`,
      network: NETWORK,
      payTo,
      amountUnits: "1000",
      l2Schema: "match",
      rawResponseMeta: {
        contentType: "application/json",
        bodyHead: body,
        l2: {
          missing: [],
          declarationHash: "h",
          responseHash: "r",
          catalogSibling: { declarationHash: catHash, status: "match", reason: null, missing: [] },
        },
      },
    } as never);

    const beforeGate = new Date("2027-01-01T12:00:00.000Z");
    const loadedBefore = await loadSellerFacts(mainId, { includeSiblingPurchases: true, decisionAt: beforeGate });
    assert.ok(loadedBefore);
    const dBefore = decidePayer(loadedBefore.facts, {
      l1NotCounted: loadedBefore.l1NotCounted,
      l0UnverifiedCause: loadedBefore.l0UnverifiedCause ?? null,
      l1Timeline: loadedBefore.l1Timeline,
      now: beforeGate,
    });
    assert.equal(dBefore.recommendation, "WARN");
    assert.ok(dBefore.reason_codes.includes("l2_not_checked"));

    const afterGate = new Date(Math.max(Date.now(), Date.parse("2027-01-02T00:00:00.000Z")));
    const loadedAfter = await loadSellerFacts(mainId, { includeSiblingPurchases: true, decisionAt: afterGate });
    assert.ok(loadedAfter);
    const dAfter = decidePayer(loadedAfter.facts, {
      l1NotCounted: loadedAfter.l1NotCounted,
      l0UnverifiedCause: loadedAfter.l0UnverifiedCause ?? null,
      l1Timeline: loadedAfter.l1Timeline,
      now: afterGate,
    });
    assert.equal(loadedAfter.facts.l2.status, "conform");
    assert.equal(dAfter.recommendation, "ALLOW");
    assert.ok(!dAfter.reason_codes.includes("l2_not_checked"));
    assert.equal(loadedAfter.siblingEvidenceEndpointIds?.l2, sibId);
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
  });
}
