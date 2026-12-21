// ============================================================
// Bazaar 引退 410 の delist（ローカル DB のみ）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql, eq } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { getDb } from "@/lib/db/client";
import { x402DelistingEvents, x402Endpoints, x402L0Probes, x402L1Purchases } from "@/lib/db/schema";
import {
  BAZAAR_RETIRED_410_DELIST_ENV,
  BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV,
  BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS,
  delistBazaarRetired410Listings,
} from "@/lib/observatory/bazaar-retired-410";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { USEBUY_CATALOG_SOURCE } from "@/lib/observatory/listing-sources";
import { resourceId as toResourceId } from "@/lib/ids/canonical";

const TEST_DB = process.env.TEST_DATABASE_URL;
const KEY = "retired410.example/v1/gone";
const URL = `https://${KEY}`;
const NOW = new Date("2031-08-10T12:00:00.000Z");
const OLD_SEEN = new Date(NOW.getTime() - (BAZAAR_RETIRED_410_MIN_UNSEEN_DAYS + 1) * 24 * 60 * 60 * 1000);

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
      lastSeenAt?: Date;
      probes: { httpStatus: number; probedAt: Date }[];
      purchase?: { status: string };
    },
  ): Promise<string> {
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events, x402_l1_purchases CASCADE`);
    const [row] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: KEY,
        resourceUrl: URL,
        source: opts.source ?? CATALOG_SOURCE,
        method: "GET",
        network: "eip155:8453",
        payTo: "0x76e142933e3ca09d3108bfa02facfec7abd879ff",
        priceAmount: "100000",
        priceAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        status: opts.status ?? "active",
        lastSeenAt: opts.lastSeenAt ?? OLD_SEEN,
        canonicalUrl: URL,
        resourceId: toResourceId("GET", URL),
      })
      .returning();
    const endpointId = row!.id;
    if (opts.probes.length > 0) {
      await db.insert(x402L0Probes).values(
        opts.probes.map((p) => ({
          endpointId,
          method: "GET",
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
}