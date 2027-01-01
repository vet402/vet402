// createdb -T tpl0102 cur_sread
// TEST_DATABASE_URL=postgres://localhost/cur_sread timeout 300 npx tsx --test --test-force-exit --test-concurrency=1 tests/shared-listing-payee.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { rowsOf } from "@/lib/settlements/upsert";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("shared listing payee (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const PAYEE = "eip155:8453:0xsharedreadpayee000000000000000000000001";
  const PAY_TO = "0xsharedreadpayee000000000000000000000001";
  const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const AMOUNT = "10000";

  async function insertEndpoint(
    db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> },
    i: number,
    over: { resource_id?: string; price_amount?: string | null; network?: string; status?: string; payee_id?: string | null; price_asset?: string } = {},
  ): Promise<string> {
    const rid = over.resource_id ?? `res-${i.toString(16).padStart(16, "0")}`;
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      ) VALUES (
        ${`key-${i}`}, ${`https://ex.example/${i}`}, 'test', 'GET', ${over.network ?? "eip155:8453"}, ${PAY_TO},
        ${over.price_amount === undefined ? AMOUNT : over.price_amount}, ${over.price_asset ?? ASSET},
        ${over.status ?? "active"}, ${`https://ex.example/${i}`}, ${rid}, ${`hash${i.toString(16).padStart(56, "0")}`},
        ${over.payee_id === undefined ? PAYEE : over.payee_id}
      ) RETURNING id::text AS id
    `),
    );
    return rows[0]!.id;
  }

  test("別 resource・同額は共有", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 1);
    await insertEndpoint(db, 2);
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("同じ resource_id の重複行だけでは共有でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const rid = "res-same-resource-id";
    const a = await insertEndpoint(db, 10, { resource_id: rid });
    await insertEndpoint(db, 11, { resource_id: rid });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), false);
  });

  test("base と eip155:8453 は共有", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 20, { network: "base" });
    await insertEndpoint(db, 21, { network: "eip155:8453" });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("資産の大文字小文字・額違い・inactive 兄弟", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 30, { price_asset: ASSET.toUpperCase() });
    await insertEndpoint(db, 31, { price_asset: ASSET.toLowerCase() });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const b = await insertEndpoint(db, 32);
    await insertEndpoint(db, 33, { price_amount: "20000" });
    assert.equal(await sharedListingPayeeForEndpoint(db, b), false);
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const c = await insertEndpoint(db, 34);
    await insertEndpoint(db, 35, { status: "delisted" });
    assert.equal(await sharedListingPayeeForEndpoint(db, c), false);
  });

  test("終えた兄弟が上限を超えていても、active な同額の兄弟を見つける", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 5000);
    for (let i = 1; i <= 501; i++) await insertEndpoint(db, 5000 + i, { status: "delisted" });
    await insertEndpoint(db, 5600);
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("payee_id が無い掲載は共有でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 40, { payee_id: null });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), false);
  });

  test("価格が無い掲載・網だけ違う掲載は共有でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const noPrice = await insertEndpoint(db, 50, { price_amount: null });
    assert.equal(await sharedListingPayeeForEndpoint(db, noPrice), false);
    assert.equal(await sharedListingPayeeForEndpoint(db, "00000000-0000-4000-8000-000000000099"), null, "行が無い");
    const a = await insertEndpoint(db, 60, { network: "eip155:8453" });
    await insertEndpoint(db, 61, { network: "eip155:1" });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), false);
  });

  test("自分が掲載を終えていても、同じ額の active な別 URL があれば共有。無ければ共有でない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const a = await insertEndpoint(db, 70, { status: "delisted" });
    assert.equal(await sharedListingPayeeForEndpoint(db, a), false);
    await insertEndpoint(db, 71);
    assert.equal(await sharedListingPayeeForEndpoint(db, a), true);
  });

  test("公開の口: 共有なら REST の check・MCP の check・decision に件数が無く、要約が理由を言う。共有でなければ件数が出る", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { decide, invalidateDecisionCache, presentDecision } = await import("@/lib/decision/decide");
    const { SHARED_LISTING_OTHERS_MESSAGE } = await import("@/lib/decision/per-listing-settlement-public");
    const { checkSellerBundle } = await import("@/lib/mcp/tools");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { productionMcpDeps } = await import("@/lib/mcp/deps");
    const { beforePaySummary } = await import("@/lib/answer-summary/before-pay");
    const { checkSellerOutput } = await import("@/lib/mcp/schemas");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const db = getDb()!;
    for (const shared of [true, false]) {
      await db.execute(sql`TRUNCATE x402_endpoints CASCADE`);
      const rid = (i: number) => resourceId("GET", `https://ex.example/${i}`);
      const a = await insertEndpoint(db, 80, { resource_id: rid(80) });
      if (shared) await insertEndpoint(db, 81, { resource_id: rid(81) });
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId: a, operatorBlacklist: false, skipScore: true });
      assert.ok(d);
      const pub = presentDecision(d, { includeScore: false });
      assert.equal("settlement_30d_real" in pub.facts!, !shared);
      assert.equal("shared_listing_payee" in pub, false);
      const { seller } = await checkSellerBundle(productionMcpDeps(), { url: "https://ex.example/80", method: "GET" });
      assert.equal(seller.not_in_catalog, false);
      assert.equal("others_30d" in seller, !shared);
      const said = beforePaySummary(seller).record?.others_30d;
      if (shared) assert.equal(said, SHARED_LISTING_OTHERS_MESSAGE);
      else assert.match(String(said), /^No payment from others seen/);
      // checkSeller を呼ぶどの口でも、答えは公開の型に合う（知らないキーを落とさず誤りにする型）。
      checkSellerOutput.parse(seller);
      // 2 回目は控えから返る。文は控えを通っても残る。
      for (let n = 0; n < 2; n++) {
        const res = await handleCheck(
          new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent("https://ex.example/80")}`, { headers: { "x-forwarded-for": shared ? "203.0.113.80" : "203.0.113.81" } }),
          productionMcpDeps(),
          { completeUrl: true, allowEndpointPin: true },
        );
        assert.equal(res.status, 200);
        const rest = (await res.json()) as { summary: { record: { others_30d?: string } } };
        assert.equal(rest.summary.record.others_30d, said);
      }
    }
  });

  test("同じ受取先の掲載が多くても、上限で止まり payee_id の索引で引く", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sharedListingPayeeForEndpoint, siblingScanSql, SHARED_LISTING_SIBLING_SCAN_CAP } = await import("@/lib/decision/shared-listing-payee");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints`);
    const uniquePayee = "eip155:8453:0xworstcasescan0000000000000000000001";
    const uniquePayTo = "0xworstcasescan0000000000000000000001";
    const ownAmount = "999999";
    await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      )
      SELECT
        'bulk-' || g::text, 'https://b.example/' || g::text, 'test', 'GET', 'eip155:8453', ${uniquePayTo},
        ${AMOUNT}, ${ASSET}, 'active', 'https://b.example/' || g::text,
        'res-bulk-' || lpad(g::text, 12, '0'), lpad(to_hex(g), 64, '0'), ${uniquePayee}
      FROM generate_series(1, 20000) AS g
    `);
    await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      )
      SELECT
        'other-' || g::text, 'https://o.example/' || g::text, 'test', 'GET', 'eip155:8453',
        '0xother' || lpad(to_hex(g), 32, '0'), ${AMOUNT}, ${ASSET}, 'active', 'https://o.example/' || g::text,
        'res-other-' || g::text, lpad('o' || to_hex(g), 64, '0'),
        'eip155:8453:0xother' || lpad(to_hex(g), 32, '0')
      FROM generate_series(1, 60000) AS g
    `);
    const ownId = rowsOf<{ id: string }>(
      await db.execute(sql`
      INSERT INTO x402_endpoints (
        resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
        status, canonical_url, resource_id, endpoint_hash, payee_id
      ) VALUES (
        'own-worst', 'https://w.example/own', 'test', 'GET', 'eip155:8453', ${uniquePayTo}, ${ownAmount},
        ${ASSET}, 'active', 'https://w.example/own', 'res-own-worst', ${"h".repeat(64)}, ${uniquePayee}
      ) RETURNING id::text AS id
    `),
    );
    const endpointId = ownId[0]!.id;
    await db.execute(sql`ANALYZE x402_endpoints`);
    assert.equal(await sharedListingPayeeForEndpoint(db, endpointId), null, "上限で打ち切り");
    const plan = rowsOf<{ "QUERY PLAN": string }>(
      await db.execute(sql`EXPLAIN ${siblingScanSql(endpointId, SHARED_LISTING_SIBLING_SCAN_CAP + 1)}`),
    ).map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(plan, /x402_endpoints_payee_id_idx/, plan);
  });
}