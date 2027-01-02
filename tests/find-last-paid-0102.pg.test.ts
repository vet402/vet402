// last_delivered_paid_usd を本物の SQL で読む（TEST_DATABASE_URL 必須）。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_BNB = "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d";
const BNB = "eip155:56";
const JPYC = "0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29";

if (!TEST_DB) {
  test("find-last-paid-0102 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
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
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases RESTART IDENTITY CASCADE`);
  };
  after(wipe);

  let seq = 0;
  const nextTx = () => "0x" + (++seq).toString(16).padStart(64, "0");

  async function endpoint(host: string, price = "3000") {
    const { db, schema } = await env();
    const url = `https://${host}/api/weather`;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${host}/api/weather`,
        resourceUrl: url,
        canonicalUrl: url,
        network: BASE,
        method: "GET",
        payTo: "0x" + (++seq).toString(16).padStart(40, "0"),
        priceAmount: price,
        priceAsset: "USDC",
        status: "active",
      } as typeof schema.x402Endpoints.$inferInsert)
      .returning();
    return ep!.id as string;
  }

  async function buy(
    endpointId: string,
    over: {
      days: number;
      at?: Date;
      spent: string;
      amount?: string;
      status?: string;
      http?: number;
      payload?: boolean;
      network?: string;
      asset?: string;
      blind?: boolean;
    },
  ) {
    const { db, schema } = await env();
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      attemptedAt: over.at ?? new Date(Date.now() - over.days * 86_400_000),
      status: over.status ?? "settled",
      httpStatusPaid: over.http ?? 200,
      payloadNonEmpty: over.payload ?? true,
      txHash: nextTx(),
      network: over.network ?? BASE,
      asset: over.asset ?? USDC_BASE,
      amountUnits: over.amount ?? over.spent,
      spentUnits: over.spent,
      ...(over.blind ? { blindUntil: new Date(Date.now() + 86_400_000) } : {}),
    } as never);
  }

  test("2回届いていて額が違う時は新しい方", async () => {
    await wipe();
    const id = await endpoint("newer.example");
    await buy(id, { days: 10, spent: "1000" });
    await buy(id, { days: 2, spent: "2000", amount: "2500" });
    const { readListingDetails, db } = await env();
    const out = await readListingDetails(db, [id], 30);
    assert.equal(out.get(id)!.lastDeliveredPaidUsd, 0.002);
  });

  test("同じ時刻に 2 つの網で届いた時も、日時・網・額は 1 件の購入から", async () => {
    await wipe();
    const id = await endpoint("tie.example");
    const at = new Date(Date.now() - 86_400_000);
    await buy(id, { days: 1, at, spent: "7000", network: "eip155:8453" });
    await buy(id, { days: 1, at, spent: "10000000000000000", network: BNB, asset: USDC_BNB });
    const { readListingDetails, db } = await env();
    const d = (await readListingDetails(db, [id], 30)).get(id)!;
    assert.deepEqual([d.lastDeliveredAt, d.lastDeliveredNetwork, d.lastDeliveredPaidUsd], [at.toISOString(), BNB, 0.01]);
    assert.deepEqual(d.deliveredByNetwork, { [BASE]: 1, [BNB]: 1 });
  });

  test("新しい方が届かなかった時は拾わない", async () => {
    await wipe();
    const id = await endpoint("fail.example");
    await buy(id, { days: 10, spent: "1000" });
    await buy(id, { days: 1, spent: "5000", status: "settle_failed", http: 500, payload: false });
    const { readListingDetails, db } = await env();
    const out = await readListingDetails(db, [id], 30);
    assert.equal(out.get(id)!.lastDeliveredPaidUsd, 0.001);
  });

  for (const [name, newer] of [
    ["決済済みでも HTTP が 2xx でない", { days: 1, http: 500 }],
    ["決済済みでも本文が空", { days: 1, payload: false }],
  ] as const) {
    test(`${name}購入の額は出さない`, async () => {
      await wipe();
      const id = await endpoint("left-out.example");
      await buy(id, { ...newer, spent: "9000" });
      await buy(id, { days: 10, spent: "1000" });
      const { readListingDetails, db } = await env();
      assert.equal((await readListingDetails(db, [id], 30)).get(id)!.lastDeliveredPaidUsd, 0.001);
    });
  }

  test("届いた購入が窓の外だけなら、額も日時も無い", async () => {
    await wipe();
    const id = await endpoint("old-only.example");
    await buy(id, { days: 31, spent: "9000" });
    const { readListingDetails, db } = await env();
    const d = (await readListingDetails(db, [id], 30)).get(id)!;
    assert.ok(!("lastDeliveredPaidUsd" in d));
    assert.equal(d.lastDeliveredAt, null);
  });

  test("新しい購入がドルで読めない時は、古いドルの額を出さない", async () => {
    await wipe();
    const id = await endpoint("yen-after-dollar.example");
    await buy(id, { days: 10, spent: "1000" });
    await buy(id, { days: 1, spent: "3000000000000000000", network: "eip155:137", asset: JPYC });
    const { readListingDetails, db } = await env();
    const d = (await readListingDetails(db, [id], 30)).get(id)!;
    assert.equal(d.lastDeliveredNetwork, "eip155:137");
    assert.ok(!("lastDeliveredPaidUsd" in d));
  });

  test("同じ時刻・同じ網の 2 件では、入れた順によらず同じ 1 件の額", async () => {
    const { readListingDetails, db, sql } = await env();
    const got: (number | undefined)[] = [];
    for (const order of [["1000", "9000"], ["9000", "1000"]]) {
      await wipe();
      const id = await endpoint("twins.example");
      const at = new Date(Date.now() - 86_400_000);
      for (const spent of order) await buy(id, { days: 1, at, spent });
      await db.execute(sql`UPDATE x402_l1_purchases SET id = ('00000000-0000-4000-8000-00000000' || spent_units)::uuid`);
      got.push((await readListingDetails(db, [id], 30)).get(id)!.lastDeliveredPaidUsd);
    }
    assert.deepEqual(got, [0.001, 0.001]);
  });

  test("BNB の 18 桁 USDC", async () => {
    await wipe();
    const id = await endpoint("bnb.example");
    await buy(id, { days: 1, spent: "10000000000000000", network: BNB, asset: USDC_BNB });
    const { readListingDetails, db } = await env();
    assert.equal((await readListingDetails(db, [id], 30)).get(id)!.lastDeliveredPaidUsd, 0.01);
  });

  test("JPYC は欄を出さない", async () => {
    await wipe();
    const id = await endpoint("jpyc.example");
    await buy(id, { days: 1, spent: "3000000000000000000", network: "eip155:137", asset: JPYC });
    const { readListingDetails, db } = await env();
    const d = (await readListingDetails(db, [id], 30)).get(id)!;
    assert.equal(d.lastDeliveredNetwork, "eip155:137", "届いた購入としては読む");
    assert.ok(!("lastDeliveredPaidUsd" in d));
  });

  test("伏せている購入は数えない", async () => {
    await wipe();
    const id = await endpoint("hidden.example");
    await buy(id, { days: 2, spent: "1000" });
    await buy(id, { days: 1, spent: "9000", blind: true });
    const { readListingDetails, db } = await env();
    assert.equal((await readListingDetails(db, [id], 30)).get(id)!.lastDeliveredPaidUsd, 0.001);
  });
}
