import assert from "node:assert/strict";
import { test } from "node:test";
import { sql, eq } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist wo5 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("flag off: probe insert does not add verdict_changed rows", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "0";
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);
  const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey: "flag-off.example/api",
        resourceUrl: "https://flag-off.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xabc",
      })
      .returning();
    const before = await db.select().from(schema.x402DelistingEvents);
    await insertProbeWithTransition(db, {
      endpointId: ep.id,
      method: "GET",
      verdict: "fail",
    });
    await insertProbeWithTransition(db, {
      endpointId: ep.id,
      method: "GET",
      verdict: "fail",
    });
    const after = await db.select().from(schema.x402DelistingEvents);
    assert.equal(after.length, before.length);
    process.env.PAID_CHANGE_NOTIFY = prev;
  });

  test("flag on: two fails writes verdict_changed", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey: "verdict.example/api",
        resourceUrl: "https://verdict.example/api",
        method: "GET",
        network: "eip155:8453",
        payTo: "0xdef",
      })
      .returning();
    await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
    await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
    const rows = await db
      .select()
      .from(schema.x402DelistingEvents)
      .where(eq(schema.x402DelistingEvents.endpointId, ep.id));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.eventType, "verdict_changed");
    process.env.PAID_CHANGE_NOTIFY = prev;
  });
}