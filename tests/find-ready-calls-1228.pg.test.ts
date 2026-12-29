// 答えに載せる宣言と網ごとの配達を、本物の表から読む（TEST_DATABASE_URL 必須）。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-ready-calls pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const env = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const schema = await import("@/lib/db/schema");
    const { readListingDetails } = await import("@/lib/find/declared-schema-read");
    return { db: getDb()!, sql, schema, readListingDetails };
  };
  const wipe = async () => {
    const { db, sql } = await env();
    await db.execute(sql`TRUNCATE x402_endpoints RESTART IDENTITY CASCADE`);
  };
  after(wipe);

  const id = (n: number) => `00000000-0000-4000-8000-0000122800${String(n).padStart(2, "0")}`;
  const decl = (name: string) => ({ properties: { input: { properties: { queryParams: { required: [name], properties: { [name]: { type: "string" } } } } } } });

  test("a row without a declaration reads the one of its twin, and its own comes first", async () => {
    await wipe();
    const { db, sql, schema, readListingDetails } = await env();
    const add = (n: number, key: string, source: string, over: object = {}) =>
      db.insert(schema.x402Endpoints).values({
        id: id(n), resourceKey: key, resourceUrl: `https://${key}`, method: "GET", network: "eip155:8453", source, status: "active", ...over,
      } as typeof schema.x402Endpoints.$inferInsert);
    await add(1, "twin.example/weather", "a");
    await add(2, "twin.example/weather", "b", { declaredSchema: decl("city"), declaredInput: { queryParams: { city: "Osaka" } } });
    await add(3, "own.example/weather", "a", { declaredSchema: decl("mine") });
    await add(4, "own.example/weather", "b", { declaredSchema: decl("other"), lastSeenAt: new Date() });
    await add(5, "gone.example/weather", "a");
    await add(6, "gone.example/weather", "b", { declaredSchema: decl("old"), status: "gone" });
    await add(7, "verb.example/weather", "a");
    await add(8, "verb.example/weather", "b", { declaredSchema: decl("post"), method: "POST" });
    const buy = (n: number, network: string, http: number, days: number, pad: string) =>
      db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        VALUES (${id(n)}::uuid, now() - (${days}::int * interval '1 day'), 'settled', ${network}, ${http}, ${http === 200}, ${"0x" + pad.repeat(64)}, '1000', '1000')`);
    await buy(1, "eip155:8453", 200, 1, "1");
    await buy(1, "eip155:8453", 200, 2, "2");
    await buy(1, "eip155:42161", 200, 1, "3");
    await buy(1, "eip155:42220", 500, 1, "4");
    await buy(1, "eip155:42220", 200, 40, "5");

    const out = await readListingDetails(db, [id(1), id(3), id(5), id(7)], 30);
    const names = (n: number) => JSON.stringify(out.get(id(n))!.declared.declaredSchema);
    assert.equal(out.size, 4);
    assert.match(names(1), /"city"/);
    assert.deepEqual(out.get(id(1))!.declared.declaredInput, { queryParams: { city: "Osaka" } });
    assert.match(names(3), /"mine"/);
    assert.equal(names(5), "null", "an inactive twin is not read");
    assert.equal(names(7), "null", "a twin with another method is not read");
    assert.deepEqual(out.get(id(1))!.deliveredByNetwork, { "eip155:8453": 2, "eip155:42161": 1 });
    assert.deepEqual(out.get(id(3))!.deliveredByNetwork, {});
    assert.equal((await readListingDetails(db, [], 30)).size, 0);
  });
}
