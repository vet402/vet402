// Robinhood EVM レーン定時取り込み — DB（冪等・同時2本・出品の最新葉・見張り）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/cur_lanein2 \
//   python3 .../memcap.py -- npx tsx --test --test-force-exit --test-concurrency=2 \
//   tests/evm-lane-robinhood-cron.pg.test.ts
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { handleIngestEvmLaneCron } from "@/app/api/cron/ingest-evm-lane/route";
import type { EvmLanePurchaseRecord, EvmLaneRootsFile } from "@/lib/observatory/evm-lane-ingest";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE = join(import.meta.dirname, "fixtures/evm-lane/robinhood-roots.json");

const ADDR01 = "0x0000000000000000000000000000000000000001";
const ADDR02 = "0x0000000000000000000000000000000000000002";
const ADDR03 = "0x0000000000000000000000000000000000000003";
const TX_AA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TX_BB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TX_CC = "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const TX_DD = "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const TX_EE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const TX_11 = `0x${"11".repeat(32)}`;
const TX_22 = `0x${"22".repeat(32)}`;
const TX_33 = `0x${"33".repeat(32)}`;
const TX_44 = `0x${"44".repeat(32)}`;
const PAYTO_LANE_11 = `0x${"00".repeat(19)}11`;
const PAYTO_LANE_AA = `0x${"00".repeat(19)}aa`;

type LaneIngestDb = NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>;

/** Neon HTTP ドライバは `batch` があると文ごとに確定する分岐に入る。 */
/** 共有の client に batch を足さない（足すと、後の試験まで Neon の分岐に入る）。 */
function asNeonHttpBranch(db: LaneIngestDb): LaneIngestDb {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "batch") return async (queries: unknown) => queries;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as LaneIngestDb;
}

function twoLeafFixture(order: "sep-dec" | "dec-sep"): EvmLaneRootsFile {
  const url = "https://lane-ingest-two.example/v1";
  const base: Omit<EvmLanePurchaseRecord, "at" | "payTo" | "amountAtomic" | "settlementTx" | "resource"> = {
    kind: "vet402-evm-purchase",
    version: 1,
    lane: "robinhood",
    chain: "eip155:4663",
    method: "GET",
    payer: ADDR01,
    asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  };
  const sep = {
    record: {
      ...base,
      resource: url,
      at: "2026-09-01T00:00:00.000Z",
      payTo: ADDR01,
      amountAtomic: "1",
      settlementTx: TX_AA,
    },
    verdict: { status: "delivered" as const },
  };
  const dec = {
    record: {
      ...base,
      resource: url,
      at: "2026-12-29T00:00:00.000Z",
      payTo: ADDR02,
      amountAtomic: "2",
      settlementTx: TX_BB,
    },
    verdict: { status: "delivered" as const },
  };
  const leaves = order === "sep-dec" ? [sep, dec] : [dec, sep];
  return {
    kind: "vet402-evm-roots",
    lane: "robinhood",
    chain: "eip155:4663",
    days: [{ day: "2026-12-29", leaves }],
  };
}

if (!TEST_DB) {
  test("evm lane robinhood cron (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("ingest: idempotent, concurrent pair, listing follows newest leaf, watchdog uses valid at UTC day", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const {
      EVM_LANE_ENDPOINT_SOURCE,
      evmLanePublicCountsFromRoots,
      ingestEvmLaneRobinhood,
      loadEvmLaneRootsJson,
      ROBINHOOD_CAIP2,
    } = await import("@/lib/observatory/evm-lane-ingest");
    const { latestPublishedRecordDay, runEvmLaneRobinhoodIngest } = await import(
      "@/lib/observatory/evm-lane-robinhood-cron"
    );
    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");

    const db = getDb()!;
    const roots = loadEvmLaneRootsJson(FIXTURE);
    const expect = evmLanePublicCountsFromRoots(roots);

    await t.test("reset Robinhood rows", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });

    const first = await ingestEvmLaneRobinhood(db, roots);
    assert.equal(first.inserted, expect.published);
    assert.equal(first.invalidSkipped, 0);

    const second = await ingestEvmLaneRobinhood(db, roots);
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, expect.published);

    const [a, b] = await Promise.all([ingestEvmLaneRobinhood(db, roots), ingestEvmLaneRobinhood(db, roots)]);
    assert.equal(a.inserted, 0);
    assert.equal(b.inserted, 0);

    const sample = roots.days[0]!.leaves[0]!.record!;
    const sampleKey = normalizeResourceKey(sample.resource);
    const payToBefore = await db.execute(sql`
      SELECT e.pay_to FROM x402_endpoints e
      WHERE e.resource_key = ${sampleKey} AND e.source = ${EVM_LANE_ENDPOINT_SOURCE}
      LIMIT 1
    `);
    const payRow = (Array.isArray(payToBefore) ? payToBefore[0] : (payToBefore as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };

    const oldOnly: EvmLaneRootsFile = {
      ...roots,
      days: [
        {
          day: "2026-09-01",
          leaves: [
            {
              record: {
                ...sample,
                at: "2026-09-01T00:00:00.000Z",
                payTo: ADDR01,
                settlementTx: TX_AA,
              },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    await ingestEvmLaneRobinhood(db, oldOnly);
    const payToAfter = await db.execute(sql`
      SELECT e.pay_to FROM x402_endpoints e
      WHERE e.resource_key = ${sampleKey} AND e.source = ${EVM_LANE_ENDPOINT_SOURCE}
      LIMIT 1
    `);
    const payRowAfter = (Array.isArray(payToAfter) ? payToAfter[0] : (payToAfter as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };
    assert.equal(payRowAfter.pay_to.toLowerCase(), payRow.pay_to.toLowerCase(), "older ingest must not change listing payTo");

    const run = await runEvmLaneRobinhoodIngest(db, roots);
    assert.equal(run.publicLatestDay, latestPublishedRecordDay(roots));
    assert.equal(run.dbLatestDay, "2026-11-08");

    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "lane-ingest-pg";
    try {
      const invalidZeroDay: EvmLaneRootsFile = {
        ...roots,
        days: [
          ...roots.days,
          {
            day: "2026-12-31",
            leaves: [
              {
                record: {
                  ...sample,
                  amountAtomic: "0",
                  at: "2026-12-31T12:00:00.000Z",
                  settlementTx: TX_CC,
                },
                verdict: { status: "delivered" },
              },
            ],
          },
        ],
      };
      const zeroRes = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: invalidZeroDay }),
        },
      );
      assert.equal(zeroRes.status, 200);
      const zeroBody = await zeroRes.json();
      assert.equal(zeroBody.ok, true);
      assert.equal(zeroBody.publicLatestDay, "2026-11-08");

      const extendDec31: EvmLaneRootsFile = {
        ...roots,
        days: [
          ...roots.days,
          {
            day: "2026-12-31",
            leaves: [
              {
                record: {
                  ...sample,
                  amountAtomic: "1",
                  at: "2026-12-31T12:00:00.000Z",
                  resource: "https://lane-ingest-dec31.example/v1",
                  settlementTx: TX_DD,
                },
                verdict: { status: "delivered" },
              },
            ],
          },
        ],
      };
      const dec31Res = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: extendDec31 }),
        },
      );
      assert.equal(dec31Res.status, 200);
      const dec31Body = await dec31Res.json();
      assert.equal(dec31Body.dbLatestDay, "2026-12-31");

      const parentMismatch: EvmLaneRootsFile = {
        kind: "vet402-evm-roots",
        lane: "robinhood",
        chain: "eip155:4663",
        days: [
          {
            day: "2026-12-31",
            leaves: [
              {
                record: {
                  ...sample,
                  amountAtomic: "1",
                  at: "2026-12-30T15:00:00.000Z",
                  resource: "https://lane-ingest-parent-mismatch.example/v1",
                  settlementTx: TX_EE,
                },
                verdict: { status: "delivered" },
              },
            ],
          },
        ],
      };
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
      const mismatchRes = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: parentMismatch }),
        },
      );
      assert.equal(mismatchRes.status, 200);
      const mismatchBody = await mismatchRes.json();
      assert.equal(mismatchBody.publicLatestDay, "2026-12-30");
      assert.equal(mismatchBody.dbLatestDay, "2026-12-30");
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
  });

  test("listing pay_to follows newest valid leaf regardless of leaf order; equal instant keeps stored payTo", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
    const db = getDb()!;
    const url = "https://lane-ingest-two.example/v1";
    const key = normalizeResourceKey(url);

    await t.test("reset", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });

    for (const order of ["sep-dec", "dec-sep", "sep-dec"] as const) {
      if (order !== "sep-dec") {
        await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
        await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
      }
      await ingestEvmLaneRobinhood(db, twoLeafFixture(order === "sep-dec" ? "sep-dec" : "dec-sep"));
      const row = await db.execute(sql`
        SELECT pay_to, price_amount::text AS amt FROM x402_endpoints
        WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
      `);
      const ep = (Array.isArray(row) ? row[0] : (row as unknown as { rows: { pay_to: string; amt: string }[] }).rows[0]) as {
        pay_to: string;
        amt: string;
      };
      assert.equal(ep.pay_to.toLowerCase(), ADDR02.toLowerCase(), `pay_to must be December winner (order ${order})`);
      assert.equal(ep.amt, "2");
    }

    const seenBefore = await db.execute(sql`
      SELECT pay_to, price_amount::text AS amt, last_seen_at::text AS seen FROM x402_endpoints
      WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    `);
    const before = (Array.isArray(seenBefore) ? seenBefore[0] : (seenBefore as unknown as { rows: Record<string, string>[] }).rows[0]) as Record<
      string,
      string
    >;

    await ingestEvmLaneRobinhood(db, twoLeafFixture("sep-dec"));
    const seenAfter = await db.execute(sql`
      SELECT pay_to, price_amount::text AS amt, last_seen_at::text AS seen FROM x402_endpoints
      WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    `);
    const after = (Array.isArray(seenAfter) ? seenAfter[0] : (seenAfter as unknown as { rows: Record<string, string>[] }).rows[0]) as Record<
      string,
      string
    >;
    assert.equal(after.pay_to, before.pay_to);
    assert.equal(after.amt, before.amt);
    assert.equal(after.seen, before.seen);

    const tieAt: EvmLaneRootsFile = {
      ...twoLeafFixture("sep-dec"),
      days: [
        {
          day: "2026-12-29",
          leaves: [
            ...twoLeafFixture("sep-dec").days[0]!.leaves,
            {
              record: {
                ...twoLeafFixture("sep-dec").days[0]!.leaves[1]!.record!,
                payTo: ADDR03,
                settlementTx: TX_CC,
              },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    await ingestEvmLaneRobinhood(db, tieAt);
    const tieRow = await db.execute(sql`
      SELECT pay_to FROM x402_endpoints WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    `);
    const tieEp = (Array.isArray(tieRow) ? tieRow[0] : (tieRow as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };
    assert.equal(tieEp.pay_to.toLowerCase(), ADDR02.toLowerCase(), "equal instant must not replace stored payTo");
  });

  test("re-ingest after deleting half the purchases fills gaps without changing listing winners", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, loadEvmLaneRootsJson, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
    const db = getDb()!;
    const mini = twoLeafFixture("dec-sep");
    const key = normalizeResourceKey(mini.days[0]!.leaves[1]!.record!.resource);
    await t.test("reset", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });
    await ingestEvmLaneRobinhood(db, mini);
    const listing = await db.execute(sql`
      SELECT pay_to FROM x402_endpoints WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    `);
    const payTo = (Array.isArray(listing) ? listing[0] : (listing as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };
    assert.equal(payTo.pay_to.toLowerCase(), ADDR02.toLowerCase());
    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2} AND tx_hash = ${TX_AA}`);
    const refill = await ingestEvmLaneRobinhood(db, mini);
    assert.equal(refill.inserted, 1);
    const payToAfter = await db.execute(sql`
      SELECT pay_to FROM x402_endpoints WHERE resource_key = ${key} AND source = ${EVM_LANE_ENDPOINT_SOURCE}
    `);
    const payRow = (Array.isArray(payToAfter) ? payToAfter[0] : (payToAfter as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
      pay_to: string;
    };
    assert.equal(payRow.pay_to.toLowerCase(), ADDR02.toLowerCase());
  });

  test("concurrent ingest on empty table inserts one purchase row per tx", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = getDb()!;
    const mini = twoLeafFixture("sep-dec");
    await t.test("reset", async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });
    const [x, y] = await Promise.all([ingestEvmLaneRobinhood(db, mini), ingestEvmLaneRobinhood(db, mini)]);
    assert.equal(x.inserted + y.inserted, 2);
    const cnt = await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
    const n = (Array.isArray(cnt) ? cnt[0] : (cnt as unknown as { rows: { n: number }[] }).rows[0]) as { n: number };
    assert.equal(n.n, 2);
  });

  test("one invalid record increments invalidSkipped and others still insert", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = getDb()!;
    const good = twoLeafFixture("sep-dec").days[0]!.leaves[0]!;
    const mixed: EvmLaneRootsFile = {
      kind: "vet402-evm-roots",
      lane: "robinhood",
      chain: "eip155:4663",
      days: [
        {
          day: "2026-09-01",
          leaves: [
            good,
            {
              record: {
                ...good.record!,
                amountAtomic: "0",
                resource: "https://lane-ingest-invalid-amount.example/v1",
                settlementTx: TX_DD,
              },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    const res = await ingestEvmLaneRobinhood(db, mixed);
    assert.equal(res.inserted, 1);
    assert.equal(res.invalidSkipped, 1);
  });

  test("db rejection of one purchase keeps the other row", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = getDb()!;
    const url = "https://lane-ingest-db-reject-purchase.example/v1";
    const base: Omit<EvmLanePurchaseRecord, "at" | "settlementTx" | "resource"> = {
      kind: "vet402-evm-purchase",
      version: 1,
      lane: "robinhood",
      chain: "eip155:4663",
      method: "GET",
      payer: ADDR01,
      payTo: ADDR01,
      asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
      amountAtomic: "1",
    };
    const roots: EvmLaneRootsFile = {
      kind: "vet402-evm-roots",
      lane: "robinhood",
      chain: "eip155:4663",
      days: [
        {
          day: "2026-12-29",
          leaves: [
            {
              record: { ...base, resource: url, at: "2026-09-01T00:00:00.000Z", settlementTx: TX_11 },
              verdict: { status: "delivered" },
            },
            {
              record: { ...base, resource: url, at: "2026-12-29T00:00:00.000Z", payTo: ADDR02, settlementTx: TX_22 },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    const trig = "evm_lane_reject_purchase_tx22";
    await t.test("reset", async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });
    try {
      await db.execute(sql.raw(`
        CREATE OR REPLACE FUNCTION ${trig}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF lower(NEW.tx_hash) = lower('${TX_22}') THEN
            RAISE EXCEPTION 'reject purchase tx22';
          END IF;
          RETURN NEW;
        END $$`));
      await db.execute(sql.raw(`CREATE TRIGGER ${trig} BEFORE INSERT ON x402_l1_purchases FOR EACH ROW EXECUTE FUNCTION ${trig}()`));
      const res = await ingestEvmLaneRobinhood(db, roots);
      assert.ok(res.invalidSkipped >= 1);
      const counts = await db.execute(sql`
        SELECT
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_11}))::int AS n11,
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_22}))::int AS n22
        FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
      `);
      const row = (Array.isArray(counts) ? counts[0] : (counts as unknown as { rows: { n11: number; n22: number }[] }).rows[0]) as {
        n11: number;
        n22: number;
      };
      assert.equal(row.n11, 1);
      assert.equal(row.n22, 0);
      const pay = await db.execute(sql`
        SELECT pay_to FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE} LIMIT 1
      `);
      const payRow = (Array.isArray(pay) ? pay[0] : (pay as unknown as { rows: { pay_to: string }[] }).rows[0]) as {
        pay_to: string;
      };
      assert.equal(payRow.pay_to.toLowerCase(), ADDR02.toLowerCase());
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
    }
  });

  test("db rejection of one listing keeps the other resource purchase", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = getDb()!;
    const urlA = "https://lane-ingest-db-reject-listing-a.example/v1";
    const urlB = "https://lane-ingest-db-reject-listing-b.example/v1";
    const at = "2026-12-29T00:00:00.000Z";
    const base: Omit<EvmLanePurchaseRecord, "payTo" | "settlementTx" | "resource"> = {
      kind: "vet402-evm-purchase",
      version: 1,
      lane: "robinhood",
      chain: "eip155:4663",
      method: "GET",
      payer: ADDR01,
      asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
      amountAtomic: "1",
      at,
    };
    const roots: EvmLaneRootsFile = {
      kind: "vet402-evm-roots",
      lane: "robinhood",
      chain: "eip155:4663",
      days: [
        {
          day: "2026-12-29",
          leaves: [
            {
              record: { ...base, resource: urlA, payTo: PAYTO_LANE_11, settlementTx: TX_33 },
              verdict: { status: "delivered" },
            },
            {
              record: { ...base, resource: urlB, payTo: PAYTO_LANE_AA, settlementTx: TX_44 },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    const trig = "evm_lane_reject_endpoint_pay_aa";
    await t.test("reset", async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_endpoints`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });
    try {
      await db.execute(sql.raw(`
        CREATE OR REPLACE FUNCTION ${trig}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF lower(NEW.pay_to) = lower('${PAYTO_LANE_AA}') THEN
            RAISE EXCEPTION 'reject listing pay aa';
          END IF;
          RETURN NEW;
        END $$`));
      await db.execute(sql.raw(
        `CREATE TRIGGER ${trig} BEFORE INSERT OR UPDATE ON x402_endpoints FOR EACH ROW EXECUTE FUNCTION ${trig}()`,
      ));
      const res = await ingestEvmLaneRobinhood(db, roots);
      assert.ok(res.invalidSkipped >= 1);
      const counts = await db.execute(sql`
        SELECT
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_33}))::int AS n33,
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_44}))::int AS n44
        FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
      `);
      const row = (Array.isArray(counts) ? counts[0] : (counts as unknown as { rows: { n33: number; n44: number }[] }).rows[0]) as {
        n33: number;
        n44: number;
      };
      assert.equal(row.n33, 1);
      assert.equal(row.n44, 0);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_endpoints`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
    }
  });

  test("neon batch branch isolates purchase rejection and refill on next run", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = asNeonHttpBranch(getDb()!);
    const url = "https://lane-ingest-neon-batch-purchase.example/v1";
    const base: Omit<EvmLanePurchaseRecord, "at" | "settlementTx" | "resource"> = {
      kind: "vet402-evm-purchase",
      version: 1,
      lane: "robinhood",
      chain: "eip155:4663",
      method: "GET",
      payer: ADDR01,
      payTo: ADDR01,
      asset: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
      amountAtomic: "1",
    };
    const roots: EvmLaneRootsFile = {
      kind: "vet402-evm-roots",
      lane: "robinhood",
      chain: "eip155:4663",
      days: [
        {
          day: "2026-12-29",
          leaves: [
            {
              record: { ...base, resource: url, at: "2026-09-01T00:00:00.000Z", settlementTx: TX_11 },
              verdict: { status: "delivered" },
            },
            {
              record: { ...base, resource: url, at: "2026-12-29T00:00:00.000Z", payTo: ADDR02, settlementTx: TX_22 },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    const trig = "evm_lane_neon_batch_reject_tx22";
    await t.test("reset", async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
    });
    try {
      await db.execute(sql.raw(`
        CREATE OR REPLACE FUNCTION ${trig}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF lower(NEW.tx_hash) = lower('${TX_22}') THEN
            RAISE EXCEPTION 'reject purchase tx22 neon';
          END IF;
          RETURN NEW;
        END $$`));
      await db.execute(sql.raw(`CREATE TRIGGER ${trig} BEFORE INSERT ON x402_l1_purchases FOR EACH ROW EXECUTE FUNCTION ${trig}()`));
      const first = await ingestEvmLaneRobinhood(db, roots);
      assert.ok(first.invalidSkipped >= 1);
      const mid = await db.execute(sql`
        SELECT
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_11}))::int AS n11,
          count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_22}))::int AS n22
        FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
      `);
      const midRow = (Array.isArray(mid) ? mid[0] : (mid as unknown as { rows: { n11: number; n22: number }[] }).rows[0]) as {
        n11: number;
        n22: number;
      };
      assert.equal(midRow.n11, 1);
      assert.equal(midRow.n22, 0);
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      const refill = await ingestEvmLaneRobinhood(db, roots);
      assert.equal(refill.inserted, 1);
      const end = await db.execute(sql`
        SELECT count(*) FILTER (WHERE lower(tx_hash) = lower(${TX_22}))::int AS n22
        FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
      `);
      const endRow = (Array.isArray(end) ? end[0] : (end as unknown as { rows: { n22: number }[] }).rows[0]) as { n22: number };
      assert.equal(endRow.n22, 1);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
    }
  });

  test("lagging 500 still includes newestInvalidDay when both apply", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { EVM_LANE_ENDPOINT_SOURCE, ingestEvmLaneRobinhood, loadEvmLaneRootsJson, ROBINHOOD_CAIP2 } = await import(
      "@/lib/observatory/evm-lane-ingest"
    );
    const db = getDb()!;
    const roots = loadEvmLaneRootsJson(FIXTURE);
    const sample = roots.days[0]!.leaves[0]!.record!;
    const trig = "evm_lane_lag_block_txdd";
    await t.test("seed through 2026-11-08", async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${EVM_LANE_ENDPOINT_SOURCE}`);
      await ingestEvmLaneRobinhood(db, roots);
    });
    const lagInvalid: EvmLaneRootsFile = {
      ...roots,
      days: [
        ...roots.days,
        {
          day: "2026-12-31",
          leaves: [
            {
              record: {
                ...sample,
                amountAtomic: "1",
                at: "2026-12-31T12:00:00.000Z",
                resource: "https://lane-ingest-lag-valid.example/v1",
                settlementTx: TX_DD,
              },
              verdict: { status: "delivered" },
            },
          ],
        },
        {
          day: "2027-01-15",
          leaves: [
            {
              record: { ...sample, amountAtomic: "0", at: "2027-01-15T00:00:00.000Z", settlementTx: TX_EE },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "lane-ingest-pg";
    try {
      await db.execute(sql.raw(`
        CREATE OR REPLACE FUNCTION ${trig}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF lower(NEW.tx_hash) = lower('${TX_DD}') THEN
            RAISE EXCEPTION 'block dec31 purchase for lag test';
          END IF;
          RETURN NEW;
        END $$`));
      await db.execute(sql.raw(`CREATE TRIGGER ${trig} BEFORE INSERT ON x402_l1_purchases FOR EACH ROW EXECUTE FUNCTION ${trig}()`));
      const res = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: lagInvalid }),
        },
      );
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.equal(body.error, "robinhood_ingest_lagging");
      assert.equal(body.newestInvalidDay, "2027-01-15");
      assert.equal(body.publicLatestDay, "2026-12-31");
      assert.equal(body.dbLatestDay, "2026-11-08");
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS ${sql.raw(trig)} ON x402_l1_purchases`);
      await db.execute(sql`DROP FUNCTION IF EXISTS ${sql.raw(trig)}()`);
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
  });

  test("newest invalid record day on 200 with newestInvalidDay in body", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { loadEvmLaneRootsJson } = await import("@/lib/observatory/evm-lane-ingest");
    const db = getDb()!;
    const roots = loadEvmLaneRootsJson(FIXTURE);
    const sample = roots.days[0]!.leaves[0]!.record!;
    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "lane-ingest-pg";
    const laggingInvalid: EvmLaneRootsFile = {
      ...roots,
      days: [
        ...roots.days,
        {
          day: "2027-01-15",
          leaves: [
            {
              record: { ...sample, amountAtomic: "0", at: "2027-01-15T00:00:00.000Z", settlementTx: TX_EE },
              verdict: { status: "delivered" },
            },
          ],
        },
      ],
    };
    try {
      const res = await handleIngestEvmLaneCron(
        new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
          headers: { authorization: "Bearer lane-ingest-pg" },
        }),
        {
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
          fetchRoots: async () => ({ ok: true, roots: laggingInvalid }),
        },
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.newestInvalidDay, "2027-01-15");
      assert.equal(body.publicLatestDay, "2026-11-08");
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
  });
}