// ============================================================
// readSellerDetailListingsSlice（ページ送りがキャッシュより先のとき）を本物の Postgres で固定する（2026-11-29）。
//   - 並びと中身が readSellerDetail の listings を切った物と同じ（Base の最新・他チェーンの新しい方・未購入は resource_key 順）
//   - 読むだけ
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_sellers_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/sellers-detail-slice.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller detail slice (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readSellerDetailListingsSlice matches readSellerDetail listings sliced", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readSellerDetail, readSellerDetailListingsSlice } = await import("@/lib/sellers/reader");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const mk = async (key: string) => {
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: key,
          resourceUrl: `https://${key}`,
          network: "eip155:8453",
          method: "GET",
          status: "active",
          priceAmount: "1000",
        })
        .returning();
      return ep.id;
    };
    let txSeq = 0;
    const buy = async (endpointId: string, at: string, network = "eip155:8453", status = "settled", http = 200) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId,
        status,
        httpStatusPaid: http,
        txHash: `0x${(++txSeq).toString(16).padStart(64, "0")}`,
        attemptedAt: new Date(at),
        network,
        spentUnits: "0",
        amountUnits: "1000",
      });

    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await mk(`slice.example/r${String(i).padStart(2, "0")}`));
    await buy(ids[0], "2026-11-20T10:00:00Z");
    await buy(ids[0], "2026-11-21T10:00:00Z");
    await buy(ids[1], "2026-11-22T10:00:00Z", "eip155:8453", "settled", 500);
    await buy(ids[2], "2026-11-19T10:00:00Z");
    await buy(ids[2], "2026-11-23T10:00:00Z", "eip155:42220"); // newer on another chain
    await buy(ids[3], "2026-11-24T10:00:00Z", "eip155:42220"); // other chain only
    await buy(ids[4], "2026-11-18T10:00:00Z");
    // ids[5..11] never bought (resource_key order)
    // Keys whose SQL collation order differs from JS localeCompare, and purchases in the same second
    // (microseconds apart, newer microseconds on the keys that sort later in JS).
    const odd = ["slice.example/Zed", "slice.example/a-b", "slice.example/b", "slice.example/B", "slice.example/a_c", "slice.example/A", "slice.example/Zz", "slice.example/b0"];
    for (const k of odd) ids.push(await mk(k));
    await buy(ids[12], "2026-11-25T10:00:00.900Z"); // Zed: newest microseconds, last in JS
    await buy(ids[13], "2026-11-25T10:00:00.100Z"); // a-b: oldest microseconds, first in JS
    await buy(ids[14], "2026-11-25T10:00:00.200Z"); // b
    await buy(ids[15], "2026-11-25T10:00:00.500Z"); // B
    // never bought: Zz sorts before b0 bytewise, after b0 in localeCompare

    const full = await readSellerDetail(db, "slice.example");
    assert.ok(full);
    const order = full.listings.map((l) => l.endpointId);
    assert.equal(order.length, 20);
    for (const [offset, limit] of [
      [0, 5],
      [3, 4],
      [5, 50],
      [11, 5],
      [12, 5],
      [1, 3],
      [2, 2],
      [7, 6],
      [13, 5],
      [18, 5],
      [15, 3],
      [20, 5],
    ] as const) {
      const slice = await readSellerDetailListingsSlice(db, "slice.example", offset, limit, full.fetchedAt);
      const want = full.listings.slice(offset, offset + limit);
      assert.deepEqual(
        slice.map((l) => l.endpointId),
        want.map((l) => l.endpointId),
        `order at offset ${offset}`,
      );
      assert.deepEqual(slice, want, `content at offset ${offset}`);
    }
  });
}
