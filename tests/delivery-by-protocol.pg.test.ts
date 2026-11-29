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

    await db.insert(schema.x402L0Probes).values([
      { endpointId: eV2.id, method: "GET", verdict: "pass", dialect: "v2" },
      { endpointId: eMpp.id, method: "GET", verdict: "pass", dialect: "mpp" },
      { endpointId: eUnk.id, method: "GET", verdict: "unverified", dialect: "unpayable" },
    ]);

    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);

    const insertPurchase = async (
      endpointId: string,
      input: {
        network: string | null;
        challenge: Record<string, unknown> | null;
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
        challenge402: input.challenge,
      });
    };

    const v2Challenge = { v: 1, protocol: "x402", x402Version: 2 };
    for (let i = 0; i < DELIVERY_BY_PROTOCOL_MIN_SAMPLE; i++) {
      await insertPurchase(eV2.id, {
        network: "eip155:8453",
        challenge: v2Challenge,
        delivered: i < 10,
        at: now,
      });
    }
    await insertPurchase(eMpp.id, {
      network: "eip155:4217",
      challenge: { v: 1, protocol: "mpp" },
      delivered: true,
      at: now,
    });
    await insertPurchase(eUnk.id, {
      network: "eip155:8453",
      challenge: null,
      delivered: false,
      at: old,
    });

    // 2026-11-30: 売り手が書く x402Version が数字でない・整数でない行でも SQL が落ちず、unknown に入る。
    await insertPurchase(eUnk.id, { network: "eip155:8453", challenge: { v: 1, protocol: "x402", x402Version: 2.5 }, delivered: false, at: now });
    await insertPurchase(eUnk.id, { network: "eip155:8453", challenge: { v: 1, protocol: "x402", document: { x402Version: "v2" } }, delivered: false, at: now });
    // Tempo の network だけで MPP に入る（challenge に protocol が無くても）。
    await insertPurchase(eMpp.id, { network: "eip155:4217", challenge: null, delivered: false, at: now });

    const body = (await readDeliveryByProtocol())!;
    const last30 = body.windows.last30d.protocols;
    const v2row = last30.find((p) => p.protocol === "x402_v2")!;
    const mpprow = last30.find((p) => p.protocol === "mpp")!;
    const unkrow = last30.find((p) => p.protocol === "unknown")!;

    assert.equal(v2row.settled, DELIVERY_BY_PROTOCOL_MIN_SAMPLE);
    assert.equal(v2row.delivered, 10);
    assert.equal(v2row.deliveryRate, 0.5);
    assert.equal(v2row.listings, 1);

    assert.equal(mpprow.settled, 2);
    assert.equal(mpprow.deliveryRate, null);
    assert.equal(mpprow.listings, 1);

    assert.equal(unkrow.settled, 2);
    assert.equal(unkrow.listings, 1);

    const all = body.windows.allTime.protocols.find((p) => p.protocol === "unknown")!;
    assert.equal(all.settled, 3);
    assert.equal(all.deliveryRate, null);
  });
}