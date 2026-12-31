// Product read paths for probe/purchase ties (sort-order-0101).
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/aall_ci1 npx tsx --test tests/sort-order-probe-tie-1231.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { readLastDeliveredL2SchemaForEndpoints } from "@/lib/delivery/last-delivered-l2-schema";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";

if (!TEST_DB) {
  test("sort-order probe tie (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function ctx() {
    const { getDb } = await import("@/lib/db/client");
    return { db: getDb()! };
  }

  let txSeq = 0;

  async function insertPurchase(opts: {
    id: string;
    endpointId: string;
    attemptedAt: string;
    network?: string;
    schemaHash?: string;
  }) {
    txSeq += 1;
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    await db.insert(schema.x402L1Purchases).values({
      id: opts.id,
      endpointId: opts.endpointId,
      status: "settled",
      network: opts.network ?? BASE,
      attemptedAt: new Date(opts.attemptedAt),
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      payTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      asset: "usdc",
      amountUnits: "1000",
      txHash: `0x${txSeq.toString(16).padStart(64, "0")}`,
      settlementVerified: true,
      l2Schema: opts.schemaHash ?? "match",
    });
  }

  async function deletePurchases(ids: string[]) {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb()!;
    for (const id of ids) {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE id = ${id}::uuid`);
    }
  }

  test("latest probe: same probed_at keeps the greater id via readNewestProbeRows", async () => {
    const ep = "11111111-1111-4111-8111-111111111111";
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "00000000-0000-4000-8000-000000000002";
    const at = "2026-12-01T12:00:00.000Z";
    const { db } = await ctx();
  try {
    await db.execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id = ${ep}::uuid`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${ep}::uuid`);
    await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, status)
      VALUES (${ep}::uuid, ${"sort-tie-" + ep}, ${"https://sort-tie.example/x"}, 'test', 'GET', 'active')`);
    const { readNewestProbeRows } = await import("@/lib/observatory/l0-rule-change");
    const insertProbes = async (order: { id: string; verdict: string }[]) => {
      for (const row of order) {
        await db.execute(sql`INSERT INTO x402_l0_probes (id, endpoint_id, probed_at, method, verdict)
          VALUES (${row.id}::uuid, ${ep}::uuid, ${at}::timestamptz, 'GET', ${row.verdict})`);
      }
      return readNewestProbeRows(db, ep);
    };
    assert.equal((await insertProbes([
      { id: high, verdict: "pass" },
      { id: low, verdict: "fail" },
    ]))[0]?.verdict, "pass");
    await db.execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id = ${ep}::uuid`);
    assert.equal((await insertProbes([
      { id: low, verdict: "fail" },
      { id: high, verdict: "pass" },
    ]))[0]?.verdict, "pass");
  } finally {
    await db.execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id = ${ep}::uuid`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${ep}::uuid`);
  }
  });

  test("latest purchase: same attempted_at keeps the greater id via lastDelivered", async () => {
    const endpointId = "22222222-2222-4222-8222-222222222222";
    const low = "00000000-0000-4000-8000-00000000000a";
    const high = "00000000-0000-4000-8000-00000000000b";
    const at = "2026-12-01T12:00:00.000Z";
    const { db } = await ctx();
    try {
      await deletePurchases([low, high]);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${endpointId}::uuid`);
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, status, pay_to, network)
        VALUES (${endpointId}::uuid, ${"sort-purchase-" + endpointId}, ${"https://sort-purchase.example/x"}, 'test', 'GET', 'active',
          '0xcccccccccccccccccccccccccccccccccccccccc', ${BASE})`);
      const insert = async (id: string) => {
        await insertPurchase({ id, endpointId, attemptedAt: at, network: BASE });
        await db.execute(sql`UPDATE x402_l1_purchases SET amount_units = ${id === high ? "2" : "1"} WHERE id = ${id}::uuid`);
      };
      await insert(low);
      await insert(high);
      const { lastDelivered } = await import("@/lib/after-pay/deps");
      const first = await lastDelivered({ endpointIds: [endpointId], network: BASE });
      await deletePurchases([low, high]);
      await insert(high);
      await insert(low);
      const second = await lastDelivered({ endpointIds: [endpointId], network: BASE });
      assert.equal(first?.amount_units, "2");
      assert.ok(!("id" in first!), "the row id stays out of the answer");
      assert.equal(second?.amount_units, "2");
    } finally {
      await deletePurchases([low, high]);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${endpointId}::uuid`);
    }
  });

  test("distinct on latest delivery: same attempted_at keeps the greater purchase id", async () => {
    const endpointId = "33333333-3333-4333-8333-333333333333";
    const low = "00000000-0000-4000-8000-00000000000c";
    const high = "00000000-0000-4000-8000-00000000000d";
    const at = "2026-12-01T12:00:00.000Z";
    const { db } = await ctx();
    try {
      await deletePurchases([low, high]);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${endpointId}::uuid`);
      await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, status, pay_to, network)
        VALUES (${endpointId}::uuid, ${"sort-l2-" + endpointId}, ${"https://sort-l2.example/x"}, 'test', 'GET', 'active',
          '0xdddddddddddddddddddddddddddddddddddddddd', ${BASE})`);
      const wanted = [{ endpointId, lastDeliveredAt: at }];
      await insertPurchase({ id: low, endpointId, attemptedAt: at, schemaHash: "match" });
      await insertPurchase({ id: high, endpointId, attemptedAt: at, schemaHash: "mismatch" });
      const forward = await readLastDeliveredL2SchemaForEndpoints(db, wanted);
      await deletePurchases([low, high]);
      await insertPurchase({ id: high, endpointId, attemptedAt: at, schemaHash: "mismatch" });
      await insertPurchase({ id: low, endpointId, attemptedAt: at, schemaHash: "match" });
      const backward = await readLastDeliveredL2SchemaForEndpoints(db, wanted);
      assert.equal(forward.get(endpointId), "mismatch");
      assert.equal(backward.get(endpointId), "mismatch");
    } finally {
      await deletePurchases([low, high]);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${endpointId}::uuid`);
    }
  });
}