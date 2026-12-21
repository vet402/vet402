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
  applyBazaarRetired410ClosureWrites,
  bazaarRetired410CandidateWhereSql,
  delistBazaarRetired410Listings,
} from "@/lib/observatory/bazaar-retired-410";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { USEBUY_CATALOG_SOURCE } from "@/lib/observatory/listing-sources";
import { resourceId as toResourceId } from "@/lib/ids/canonical";

const TEST_DB = process.env.TEST_DATABASE_URL;
const KEY = "retired410.example/v1/gone";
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
      probes: { httpStatus: number | null; probedAt: Date; method?: string }[];
      purchase?: { status: string };
      withCatalogPass?: boolean;
      key?: string;
      reset?: boolean;
    },
  ): Promise<string> {
    if (opts.reset !== false) {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events, x402_l1_purchases, x402_catalog_passes, x402_catalog_cursors CASCADE`,
      );
      if (opts.withCatalogPass !== false) {
        await seedStrongPass(db, new Date(NOW.getTime() - 12 * 60 * 60 * 1000));
      }
    }
    const method = opts.method ?? "GET";
    const key = opts.key ?? KEY;
    const url = `https://${key}`;
    const [row] = await db
      .insert(x402Endpoints)
      .values({
        resourceKey: key,
        resourceUrl: url,
        source: opts.source ?? CATALOG_SOURCE,
        method,
        network: "eip155:8453",
        payTo: "0x76e142933e3ca09d3108bfa02facfec7abd879ff",
        priceAmount: "100000",
        priceAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        status: opts.status ?? "active",
        lastSeenAt: opts.lastSeenAt ?? OLD_SEEN,
        canonicalUrl: url,
        resourceId: toResourceId(method, url),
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

  test("旗 off では active のまま・件数 SQL を打たない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: undefined, [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      const r = await delistBazaarRetired410Listings({ now: NOW });
      assert.equal(r.candidates, 0);
      assert.equal(r.closedIds.length, 0);
      assert.equal(r.enabled, false);
      const [ep] = await db.select({ status: x402Endpoints.status }).from(x402Endpoints);
      assert.equal(ep?.status, "active");
    });
  });

  test("410→402→410 は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 402, probedAt: new Date("2031-08-05T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("410→410→402 は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-05T00:00:00.000Z") },
          { httpStatus: 402, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("410→410→500 は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-05T00:00:00.000Z") },
          { httpStatus: 500, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("410→410→null は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-05T00:00:00.000Z") },
          { httpStatus: null, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
    });
  });

  test("402→410→410 は閉じる", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on", [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
      const endpointId = await seedEndpoint(db, {
        probes: [
          { httpStatus: 402, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-05T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-09T00:00:00.000Z") },
        ],
      });
      assert.deepEqual((await delistBazaarRetired410Listings({ now: NOW })).closedIds, [endpointId]);
    });
  });

  test("1時刻だけは閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      await seedEndpoint(db, {
        probes: [{ httpStatus: 410, probedAt: new Date("2031-08-09T00:00:00.000Z") }],
      });
      assert.equal((await delistBazaarRetired410Listings({ now: NOW })).closedIds.length, 0);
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
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION retired410_refuse_delist_event() RETURNS trigger AS $f$
        BEGIN RAISE EXCEPTION 'retired410_delist_event_blocked'; END $f$ LANGUAGE plpgsql`);
      await db.execute(sql`
        CREATE TRIGGER retired410_refuse_delist_event_trg
        BEFORE INSERT ON x402_delisting_events
        FOR EACH ROW
        WHEN (NEW.event_type = 'delisted')
        EXECUTE FUNCTION retired410_refuse_delist_event()`);
      try {
        await assert.rejects(
          () => applyBazaarRetired410ClosureWrites(db, { now: NOW, today: "2031-08-10" }),
          (error: unknown) =>
            /retired410_delist_event_blocked/.test(
              `${String(error)} ${String((error as { cause?: unknown }).cause)}`,
            ),
        );
        const [ep] = await db.select().from(x402Endpoints).where(eq(x402Endpoints.id, endpointId));
        assert.equal(ep?.status, "active");
        const events = await db.select().from(x402DelistingEvents).where(eq(x402DelistingEvents.endpointId, endpointId));
        assert.equal(events.length, 0);
      } finally {
        await db.execute(sql`DROP TRIGGER IF EXISTS retired410_refuse_delist_event_trg ON x402_delisting_events`);
        await db.execute(sql`DROP FUNCTION IF EXISTS retired410_refuse_delist_event()`);
      }
    });
  });

  test("判定履歴の1件が失敗しても残りの閉じた行は書き続ける", async () => {
    const db = getDb()!;
    await withEnv(
      { [BAZAAR_RETIRED_410_DELIST_ENV]: "on", PAID_CHANGE_NOTIFY: "1" },
      async () => {
        const firstId = await seedEndpoint(db, {
          key: "retired410.example/v1/gone-a",
          lastSeenAt: new Date(OLD_SEEN.getTime() - 24 * 60 * 60 * 1000),
          probes: [
            { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
            { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
          ],
        });
        const secondId = await seedEndpoint(db, {
          key: "retired410.example/v1/gone-b",
          reset: false,
          probes: [
            { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
            { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
          ],
        });
        if (!/^[0-9a-f-]{36}$/i.test(firstId)) throw new Error("endpoint id is not a uuid");
        await db.execute(sql.raw(`
          CREATE OR REPLACE FUNCTION retired410_refuse_one_verdict() RETURNS trigger AS $f$
          BEGIN
            IF NEW.event_type = 'verdict_changed' AND NEW.endpoint_id = '${firstId}'::uuid THEN
              RAISE EXCEPTION 'retired410_verdict_history_blocked';
            END IF;
            RETURN NEW;
          END $f$ LANGUAGE plpgsql`));
        await db.execute(sql`
          CREATE TRIGGER retired410_refuse_one_verdict_trg
          BEFORE INSERT ON x402_delisting_events
          FOR EACH ROW
          EXECUTE FUNCTION retired410_refuse_one_verdict()`);
        const lines: string[] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => {
          lines.push(args.map(String).join(" "));
        };
        try {
          const closed = await applyBazaarRetired410ClosureWrites(db, { now: NOW, today: "2031-08-10" });
          assert.deepEqual(closed.slice().sort(), [firstId, secondId].slice().sort());
          const statuses = await db.select({ id: x402Endpoints.id, status: x402Endpoints.status }).from(x402Endpoints);
          assert.equal(statuses.every((row) => row.status === "delisted"), true);
          const verdicts = await db
            .select()
            .from(x402DelistingEvents)
            .where(eq(x402DelistingEvents.eventType, "verdict_changed"));
          assert.equal(verdicts.some((row) => row.endpointId === firstId), false);
          assert.equal(verdicts.some((row) => row.endpointId === secondId), true);
          assert.equal(lines.some((line) => line.includes(firstId)), true);
        } finally {
          console.error = originalError;
          await db.execute(sql`DROP TRIGGER IF EXISTS retired410_refuse_one_verdict_trg ON x402_delisting_events`);
          await db.execute(sql`DROP FUNCTION IF EXISTS retired410_refuse_one_verdict()`);
        }
      },
    );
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

  test("件数 SQL の計画は本物の証拠条件を含み Seq Scan だけでは合格しない", async () => {
    const db = getDb()!;
    await seedEndpoint(db, {
      probes: [
        { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
        { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
      ],
    });
    await db.execute(sql`SET enable_seqscan = off`);
    try {
      const plan = rowsOf<{ "QUERY PLAN": string }>(
        await db.execute(sql`
          EXPLAIN (FORMAT TEXT)
          SELECT count(*)::int AS n
          FROM x402_endpoints e
          WHERE ${bazaarRetired410CandidateWhereSql(NOW, "e")}`),
      );
      const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
      assert.match(text, /x402_l0_probes/);
      assert.match(text, /Index Scan|Bitmap Index Scan|Bitmap Heap Scan/i);
      assert.equal(/Seq Scan/i.test(text) && !/Index Scan|Bitmap/i.test(text), false);
    } finally {
      await db.execute(sql`SET enable_seqscan = on`);
    }
  });

  test("数えたあとに last_seen_at が戻った行は閉じない", async () => {
    const db = getDb()!;
    await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on" }, async () => {
      const endpointId = await seedEndpoint(db, {
        probes: [
          { httpStatus: 410, probedAt: new Date("2031-08-01T00:00:00.000Z") },
          { httpStatus: 410, probedAt: new Date("2031-08-02T00:00:00.000Z") },
        ],
      });
      await db
        .update(x402Endpoints)
        .set({ lastSeenAt: NOW })
        .where(eq(x402Endpoints.id, endpointId));
      const closed = await applyBazaarRetired410ClosureWrites(db, { now: NOW, today: "2031-08-10" });
      assert.equal(closed.length, 0);
      const [ep] = await db.select({ status: x402Endpoints.status }).from(x402Endpoints).where(eq(x402Endpoints.id, endpointId));
      assert.equal(ep?.status, "active");
    });
  });
}

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}