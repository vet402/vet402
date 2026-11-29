import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("delivery-by-protocol (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("protocol buckets, unknown, and minSample null rate", async () => {
    const { readDeliveryByProtocol, DELIVERY_BY_PROTOCOL_MIN_SAMPLE } = await import(
      "@/lib/observatory/delivery-by-protocol"
    );
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_l0_probes, x402_l1_purchases, x402_endpoints CASCADE`);

    const mkEndpoint = async (key: string, network: string | null) => {
      const [e] = await db
        .insert(schema.x402Endpoints)
        .values({ resourceKey: key, resourceUrl: `https://${key}`, method: "GET", network, payTo: "0x1111111111111111111111111111111111111111" })
        .returning();
      return e;
    };

    const eV2 = await mkEndpoint("v2.example/a", "eip155:8453");
    const eMpp = await mkEndpoint("mpp.example/a", "eip155:4217");
    const eUnk = await mkEndpoint("unk.example/a", "eip155:8453");

    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);
    const before = (d: Date, minutes: number) => new Date(d.getTime() - minutes * 60_000);
    const after = (d: Date, minutes: number) => new Date(d.getTime() + minutes * 60_000);

    // eFlip spoke v1 before its purchase and v2 only afterwards: the purchase stays v1, the listing counts v2.
    // eLate has a dialect (v1) only after its purchase: the first one after it is used.
    // eNone never recorded a dialect: the purchase is unknown.
    const eFlip = await mkEndpoint("flip.example/a", "eip155:8453");
    const eLate = await mkEndpoint("late.example/a", "eip155:8453");
    const eNone = await mkEndpoint("none.example/a", "eip155:8453");
    await db.insert(schema.x402L0Probes).values([
      { endpointId: eV2.id, method: "GET", verdict: "pass", dialect: "both", probedAt: before(old, 60) },
      { endpointId: eMpp.id, method: "GET", verdict: "pass", dialect: "mpp", probedAt: before(old, 60) },
      { endpointId: eUnk.id, method: "GET", verdict: "unverified", dialect: "unpayable", probedAt: before(old, 60) },
      { endpointId: eFlip.id, method: "GET", verdict: "pass", dialect: "v1", probedAt: before(now, 60) },
      { endpointId: eFlip.id, method: "GET", verdict: "pass", dialect: null, probedAt: before(now, 30) },
      { endpointId: eFlip.id, method: "GET", verdict: "pass", dialect: "v2", probedAt: after(now, 30) },
      { endpointId: eLate.id, method: "GET", verdict: "fail", dialect: null, probedAt: before(now, 60) },
      { endpointId: eLate.id, method: "GET", verdict: "pass", dialect: "v1", probedAt: after(now, 30) },
      { endpointId: eLate.id, method: "GET", verdict: "pass", dialect: "v2", probedAt: after(now, 90) },
      { endpointId: eNone.id, method: "GET", verdict: "fail", dialect: null, probedAt: before(now, 60) },
    ]);

    const insertPurchase = async (
      endpointId: string,
      input: {
        network: string | null;
        delivered: boolean;
        at: Date;
      },
    ) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        network: input.network,
        spentUnits: "1000",
        attemptedAt: input.at,
        httpStatusPaid: input.delivered ? 200 : 400,
        payloadNonEmpty: input.delivered,
      });
    };

    for (let i = 0; i < DELIVERY_BY_PROTOCOL_MIN_SAMPLE; i++) {
      await insertPurchase(eV2.id, {
        network: "eip155:8453",
        delivered: i < 10,
        at: now,
      });
    }
    await insertPurchase(eMpp.id, {
      network: "eip155:4217",
      delivered: true,
      at: now,
    });
    await insertPurchase(eUnk.id, {
      network: "eip155:8453",
      delivered: false,
      at: old,
    });

    // Tempo の network だけで MPP に入る（出品の dialect が v2 でも）。
    await insertPurchase(eV2.id, { network: "eip155:4217", delivered: false, at: now });
    // 購入の時点の dialect で分ける（後で v2 に変わっても v1 のまま）。
    await insertPurchase(eFlip.id, { network: "eip155:8453", delivered: true, at: now });
    // 購入より前に dialect の記録が無ければ、購入の後で最初の dialect（v1）。後の v2 ではない。
    await insertPurchase(eLate.id, { network: "eip155:8453", delivered: false, at: now });
    // dialect の記録が一度も無ければ unknown。
    await insertPurchase(eNone.id, { network: "eip155:8453", delivered: false, at: now });

    const body = (await readDeliveryByProtocol())!;
    const last30 = body.windows.last30d.protocols;
    const v2row = last30.find((p) => p.protocol === "x402_v2")!;
    const mpprow = last30.find((p) => p.protocol === "mpp")!;
    const unkrow = last30.find((p) => p.protocol === "unknown")!;

    assert.equal(v2row.settled, DELIVERY_BY_PROTOCOL_MIN_SAMPLE);
    assert.equal(v2row.delivered, 10);
    assert.equal(v2row.deliveryRate, 0.5);
    assert.equal(v2row.listings, 3, "eV2 (both), eFlip and eLate (latest probe v2)");

    const v1row = last30.find((p) => p.protocol === "x402_v1")!;
    assert.equal(v1row.settled, 2, "eFlip (v1 before) and eLate (first after is v1)");
    assert.equal(v1row.delivered, 1);
    assert.equal(v1row.listings, 0);

    assert.equal(mpprow.settled, 2);
    assert.equal(mpprow.deliveryRate, null);
    assert.equal(mpprow.listings, 1);

    assert.equal(unkrow.settled, 1, "eNone only; eUnk's purchase is older than 30 days");
    assert.equal(unkrow.listings, 2, "eUnk (unpayable) and eNone (no dialect)");

    const all = body.windows.allTime.protocols.find((p) => p.protocol === "unknown")!;
    assert.equal(all.settled, 2);
    assert.equal(all.deliveryRate, null);
  });
}