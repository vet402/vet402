// 購入の番号の 2 つの形（uuid・<network>:<transaction>）が同じ記録に着くことと、購入の一覧が endpoint_id でも引けること。
// Run: TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit tests/purchase-ref.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("purchase ref pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  const TX = `0x${"1f".repeat(32)}`;
  const BLIND_TX = `0x${"2e".repeat(32)}`;
  const HASH = "d".repeat(64);
  const NETWORK = "eip155:8453";
  const req = (path = "") => new NextRequest(`http://localhost/x${path}`, { headers: { "x-forwarded-for": "203.0.113.9" } });

  async function seed() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, purchase_receipts, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({ resourceKey: "ref.example/api", resourceUrl: "https://ref.example/api", network: NETWORK, method: "GET", payTo: `0x${"c".repeat(40)}` })
      .returning();
    await db.execute(sql`UPDATE x402_endpoints SET endpoint_hash = ${HASH}, canonical_url = 'https://ref.example/api' WHERE id = ${ep!.id}`);
    const base = { endpointId: ep!.id, status: "settled", network: NETWORK, amountUnits: "1000", spentUnits: "1000", httpStatusPaid: 200, payloadNonEmpty: true, attemptedAt: new Date("2026-12-01T12:00:00Z") };
    const [open] = await db.insert(schema.x402L1Purchases).values({ ...base, txHash: TX }).returning();
    const [blind] = await db.insert(schema.x402L1Purchases).values({ ...base, txHash: BLIND_TX }).returning();
    await db.execute(sql`UPDATE x402_l1_purchases SET blind_until = now() + interval '1 day' WHERE id = ${blind!.id}`);
    return { db, endpoint: ep!.id, purchase: open!.id };
  }

  test("<network>:<transaction> は同じ購入の uuid に着く。大小・符号化・網の別名も同じ", async () => {
    const { db, purchase } = await seed();
    const { parsePurchaseRef, purchaseUuidOf } = await import("@/lib/observatory/purchase-ref");
    const find = (raw: string) => purchaseUuidOf(db as never, parsePurchaseRef(raw)!);
    assert.equal(await find(`${NETWORK}:${TX}`), purchase);
    assert.equal(await find(`${NETWORK}:0x${TX.slice(2).toUpperCase()}`), purchase);
    assert.equal(await find(encodeURIComponent(`${NETWORK}:${TX}`)), purchase);
    assert.equal(await find(`base:${TX}`), purchase);
    assert.equal(await find(`eip155:42220:${TX}`), null, "別の網の同じ取引番号は別の購入");
    assert.equal(await find(`${NETWORK}:${BLIND_TX}`), null, "まだ公開していない購入は、番号を当てても無いと答える");
  });

  test("evidence は 2 つの形で同じ購入を返す。まだ公開していない購入は 404", async () => {
    const { purchase } = await seed();
    const { GET } = await import("@/app/api/v1/evidence/[purchaseId]/route");
    const read = async (purchaseId: string) => {
      const res = await GET(req(), { params: Promise.resolve({ purchaseId }) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const [byUuid, byTx, hidden] = [await read(purchase), await read(`${NETWORK}:${TX}`), await read(`${NETWORK}:${BLIND_TX}`)];
    assert.equal(byUuid.status, 200);
    assert.equal(byTx.status, 200);
    assert.ok(JSON.stringify(byTx.body).includes(purchase));
    assert.deepEqual(Object.keys(byTx.body), Object.keys(byUuid.body));
    assert.equal(hidden.status, 404);
    assert.match(String(hidden.body.message), /uuid.*eip155:8453:0x/);
  });

  test("receipts/{id} は <network>:<transaction> を 400 にしない", async () => {
    await seed();
    const { GET } = await import("@/app/api/v1/receipts/[purchaseId]/route");
    const res = await GET(req(), { params: Promise.resolve({ purchaseId: `${NETWORK}:${TX}` }) });
    assert.equal(res.status, 404, "受領証をまだ作っていない購入");
    assert.equal(((await res.json()) as { error: string }).error, "not_found");
  });

  test("購入の一覧は endpoint_id（sha256）でも uuid と同じ本文を返す", async () => {
    const { endpoint } = await seed();
    const { GET } = await import("@/app/api/v1/observatory/endpoints/[id]/purchases/route");
    const read = async (id: string) => {
      const res = await GET(req(), { params: Promise.resolve({ id }) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const [byUuid, byHash, none] = [await read(endpoint), await read(HASH), await read("e".repeat(64))];
    assert.equal(byUuid.status, 200);
    assert.equal(byHash.status, 200);
    assert.deepEqual(byHash.body, byUuid.body);
    assert.equal(none.status, 404);
    assert.match(String(none.body.message), /resolve\?q=/);
  });

  test("changes: 記録の無いホストは空の一覧に note を付ける。kys: 載っていないホストは次の手を返す", async () => {
    await seed();
    const changes = await import("@/app/api/v1/observatory/changes/route");
    const body = (await (await changes.GET(req("?host=https://none.example/a"))).json()) as Record<string, unknown>;
    assert.deepEqual(body, { note: "vet402 has no change on record for none.example.", changes: [] });
    const kys = await import("@/app/api/v1/kys/route");
    const missing = await kys.GET(req("?host=https://none.example/a"));
    assert.equal(missing.status, 404);
    const answer = (await missing.json()) as Record<string, string>;
    assert.equal(answer.error, "not_in_catalog");
    assert.match(answer.message!, /none\.example.*api\/v1\/check\?url=/);
  });
}
