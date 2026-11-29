import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist payload parity (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("changes JSON and webhook data deepEqual for delisted, settle_drop, verdict_changed", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
    const { toPublicChange } = await import("@/lib/observatory/public-change");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_delisting_events CASCADE`);

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey: "parity.example/api",
        resourceUrl: "https://parity.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xparity",
        status: "delisted",
      })
      .returning();

    const fixtures: Array<{
      eventType: string;
      prevValue: Record<string, unknown>;
      newValue: Record<string, unknown>;
      createdAt: Date;
    }> = [
      {
        eventType: "delisted",
        prevValue: { status: "active" },
        newValue: { status: "delisted" },
        createdAt: new Date("2026-11-29T08:00:01.000Z"),
      },
      {
        eventType: "settle_drop",
        prevValue: { calls30d: 120 },
        newValue: { calls30d: 30 },
        createdAt: new Date("2026-11-29T08:00:02.000Z"),
      },
      {
        eventType: "verdict_changed",
        prevValue: { word: "unverified" },
        newValue: { word: "fail", probedAt: "2026-11-29T08:00:03.000Z" },
        createdAt: new Date("2026-11-29T08:00:03.000Z"),
      },
    ];

    const insertedIds: string[] = [];
    for (const f of fixtures) {
      const [row] = await db
        .insert(schema.x402DelistingEvents)
        .values({
          endpointId: ep.id,
          eventType: f.eventType,
          detectedOn: "2026-11-29",
          prevValue: f.prevValue,
          newValue: f.newValue,
          createdAt: f.createdAt,
        })
        .returning();
      insertedIds.push(row!.id);
    }

    const changes = await listObservatoryChanges({ host: "parity.example", limit: 10 });
    assert.equal(changes.length, 3);

    for (const id of insertedIds) {
      const fromFeed = changes.find((c) => c.changeId === id);
      assert.ok(fromFeed, id);
      const [dbRow] = await db
        .select()
        .from(schema.x402DelistingEvents)
        .where(eq(schema.x402DelistingEvents.id, id));
      const fromFn = toPublicChange({
        id: dbRow!.id,
        endpointId: ep.id,
        eventType: dbRow!.eventType,
        detectedOn: dbRow!.detectedOn,
        prevValue: dbRow!.prevValue,
        newValue: dbRow!.newValue,
        createdAt: dbRow!.createdAt,
        resourceKey: "parity.example/api",
      });
      assert.deepEqual(fromFeed, fromFn);
      assert.equal(fromFeed!.publishedAt, dbRow!.createdAt!.toISOString());
    }
  });
}