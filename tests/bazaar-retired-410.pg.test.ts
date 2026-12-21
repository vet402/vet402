// ============================================================
// Bazaar 引退 410 の delist（ローカル DB のみ）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { getDb } from "@/lib/db/client";
import { x402DelistingEvents, x402Endpoints, x402L0Probes, x402L1Purchases } from "@/lib/db/schema";
import {
  BAZAAR_RETIRED_410_DELIST_ENV,
  BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV,
  BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS,
  applyBazaarRetired410ClosureWrites,
  delistBazaarRetired410Listings,
  resetBazaarRetired410OffCountCacheForTests,
} from "@/lib/observatory/bazaar-retired-410";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { USEBUY_CATALOG_SOURCE } from "@/lib/observatory/listing-sources";
import { resourceId as toResourceId } from "@/lib/ids/canonical";

const TEST_DB = process.env.TEST_DATABASE_URL;
const KEY = "retired410.example/v1/gone";
const URL = `https://${KEY}`;
const NOW = new Date("2031-08-10T12:00:00.000Z");
const OLD_SEEN = new Date(NOW.getTime() - (BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS + 1) * 24 * 60 * 60 * 1000);
const CDP = CATALOG_SOURCE;

async function seedStrongPass(db: NonNullable<ReturnType<typeof getDb>>, completedAt: Date, passSeq = 1): Promise<void> {
  await db.execute(sql`
    INSERT INTO x402_catalog_cursors (source, next_offset, pass_seq, pass_pages_read, pass_pages_failed, created_at, last_strong_pass_completed_at, last_pass_completed_at)
    VALUES (${CDP}, 0, ${passSeq + 1}, 1, 0, ${completedAt.toISOString()}::timestamptz, ${completedAt.toISOString()}::timestamptz, ${completedAt.toISOString()}::timestamptz)
    ON CONFLICT (source) DO UPDATE
      SET last_strong_pass_completed_at = excluded.last_strong_pass_completed_at,
          last_pass_completed_at = excluded.last_pass_completed_at,
          created_at = excluded.created_at`);
  await db.execute(sql`
    INSERT INTO x402_catalog_passes (source, pass_seq, started_at, completed_at, total_at_close, pages_read, pages_failed, weak)
    VALUES (${CDP}, ${passSeq}, ${completedAt.toISOString()}::timestamptz, ${completedAt.toISOString()}::timestamptz, 100, 10, 0, false)
    ON CONFLICT (source, pass_seq) DO NOTHING`);
}

if (!TEST_DB) {
  test("bazaar retired 410 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  function withEnv<T>(pairs: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
    const prev: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(pairs)) {
      prev[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return fn().finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
  }

  async function seedEndpoint(
    db: NonNullable<ReturnType<typeof getDb>>,
    opts: {
      source?: string;
      status?: string;
      method?: string;
      lastSeenAt?: Date;
      probes: { httpStatus: number; probedAt: Date; method?: string }[];
      purchase?: { status: string };
      withCatalogPass?: boolean;
    },
  ): Promise<string> {
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events, x402_l1_purchases, x402_catalog_passes, x402_catalog_cursors CASCADE`,
    );
    if (opts.withCatalogPass !== false) {
      await seedStrongPass(db, new Date(NOW.getTime() - 12 * 60 * 60 * 1000));
    }
    const method = opts.method ?? "GET";
    const [row] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: KEY,
        resourceUrl: URL,
        source: opts.source ?? CATALOG_SOURCE,
        method,
        network: "eip155:8453",
        payTo: "0x76e142933e3ca09d3108bfa02facfec7abd879ff",
        priceAmount: "100000",
        priceAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        status: opts.status ?? "active",
        lastSeenAt: opts.lastSeenAt ?? OLD_SEEN,
        canonicalUrl: URL,
        resourceId: toResourceId(method, URL),
      })
      .returning();
    const endpointId = row!.id;
    if (opts.probes.length > 0) {
      await db.insert(x402L0Probes).values(
        opts.probes.map((p) => ({
          endpointId,
          method: p.method ?? method,
          verdict: "fail",
          httpStatus: p.httpStatus,
          failReason: "no_402",
          probedAt: p.probedAt,
        })),
      );
    }
    if (opts.purchase) {
      await db.insert(x402L1Purchases).values({
        endpointId,
        status: opts.purchase.status,
        network: "eip155:8453",
        payTo: "0x76e142933e3ca09d3108bfa02facfec7abd879ff",
        spentUnits: "100000",
        amountUnits: "100000",
      });
    }
    return endpointId;
  }

  test("旗 off では active のまま・件数だけ返す", async () => {
    resetBazaarRetired410OffCountCacheForTests();
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: undefined, [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const r = await delistBazaarRetired410Listings({ now: NOW });
      assert.equal(r.candidates, 1);
      assert.equal(r.closedIds.length, 0);
      assert.equal(r.enabled, false);
      const r2 = await delistBazaarRetired410Listings({ now: NOW });
      assert.equal(r2.candidates, 1, "同一 UTC 日は件数 SQL を再実行しない");
      const [ep] = await db.select({ status: x402Endpoints.status }).from(x402Endpoints);
      assert.equal(ep?.status, "active");
    });
  });

  test("410 が1回だけ・404・7日以内・別 source は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on", [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
      await seedEndpoint(db, {
        probes: [{ httpStatus: 410, probedAt: new Date("2031-08-09T00:00:00.000Z") }],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);

      await seedEndpoint(db, {
        probes: [
          { httpStatus: 404, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 404, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);

      await seedEndpoint(db, {
        lastSeenAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000),
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-08T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);

      await seedEndpoint(db, {
        source: USEBUY_CATALOG_SOURCE,
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("同時刻の 410 が2行だけでは閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("同時刻に 402 と 410 が混ざると閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      const ts = new Date("2031-08-02T00:00:00.000Z");
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 402, probedAt: ts },
          { httpStatus: 410, probedAt: ts },
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("POST 出品で GET の 410 だけでは閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        method: "POST",
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z"), method: "GET" },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z"), method: "GET" },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("直近7日に強い Bazaar 周回が無ければ閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        withCatalogPass: false,
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const r = await delistBazaarRetired410Listings({ now: NOW });
      assert.equal(r.closedIds.length, 0);
      assert.equal(r.skipReason, "no_complete_bazaar_pass_7d");
    });
  });

  test("条件を満たす行は delisted・イベント付き。settle_failed の購入行は残る", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on", [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
      const endpointId = await seedEndpoint(db, {
        purchase: { status: "settle_failed" },
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const r = await delistBazaarRetired410Listings({ now: NOW });
      assert.deepEqual(r.closedIds, [endpointId]);
      const [ep] = await db.select().from(x402Endpoints);
      assert.equal(ep?.status, "delisted");
      const events = await db.select().from(x402DelistingEvents).where(eq(x402DelistingEvents.endpointId, endpointId));
      assert.equal(events.length, 1);
      assert.equal(events[0]?.eventType, "delisted");
      assert.equal((events[0]?.prevValue as { reconcile?: string })?.reconcile, "bazaar_retired_410");
      const purchases = await db.select().from(x402L1Purchases).where(eq(x402L1Purchases.endpointId, endpointId));
      assert.equal(purchases.length, 1);
      assert.equal(purchases[0]?.status, "settle_failed");
    });
  });

  test("書き込みが途中で失敗したら status もイベントも残らない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      const endpointId = await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const pg = db as PostgresJsDatabase<typeof schema>;
      await assert.rejects(
        () =>
          pg.transaction(async (tx) =>
            applyBazaarRetired410ClosureWrites(tx as NonNullable<ReturnType<typeof getDb>>, {
              now: NOW,
              today: "2031-08-10",
              breakBeforeDelistEvents: true,
            }),
          ),
        /bazaar_retired_410_test_break/,
      );
      const [ep] = await db.select().from(x402Endpoints).where(eq(x402Endpoints.id, endpointId));
      assert.equal(ep?.status, "active");
      const events = await db.select().from(x402DelistingEvents).where(eq(x402DelistingEvents.endpointId, endpointId));
      assert.equal(events.length, 0);
    });
  });

  test("dry-run on では UPDATE しない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on", [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const r = await delistBazaarRetired410Listings({ now: NOW });
      assert.equal(r.candidates, 1);
      assert.equal(r.closedIds.length, 0);
      assert.equal(r.dryRun, true);
      const [ep] = await db.select({ status: x402Endpoints.status }).from(x402Endpoints);
      assert.equal(ep?.status, "active");
    });
  });

  test("Bazaar に再掲載された active 行は対象外", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        lastSeenAt: new Date(NOW.getTime() - 1 * 60 * 60 * 1000),
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("旗 off の件数 SQL は Index Scan 系のプランになりうる", async () => {
    const db = getDb()!;
    await seedEndpoint(db, {
      probes: [
        { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
        { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
      ],
    });
    const plan = rowsOf<{ "QUERY PLAN": string }>(
      await db.execute(sql`
        EXPLAIN (FORMAT TEXT)
        SELECT count(*)::int AS n
        FROM x402_endpoints e
        WHERE e.source = ${CDP}
          AND e.status = 'active'
          AND e.last_seen_at < ${NOW.toISOString()}::timestamptz - make_interval(days => ${BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS})`),
    );
    const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(text, /Index Scan|Bitmap|Seq Scan/i);
  });
}

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}