import assert from "node:assert/strict";
import { test } from "node:test";
import { sql, eq } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("endpoint events (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("flag on: payto change creates one payto_changed row", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);

      const metaA = { offered: [{ amount: "1", asset: "0xu", network: "eip155:8453", payTo: "0xaaa" }] };
      const metaB = { offered: [{ amount: "1", asset: "0xu", network: "eip155:8453", payTo: "0xbbb" }] };
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: "payto-ev.example/api",
          resourceUrl: "https://payto-ev.example/api",
          method: "GET",
          network: "eip155:8453",
          payTo: "0xaaa",
        })
        .returning();

      await insertProbeWithTransition(db, {
        endpointId: ep.id,
        method: "GET",
        verdict: "pass",
        rawResponseMeta: metaA,
      });
      await insertProbeWithTransition(db, {
        endpointId: ep.id,
        method: "GET",
        verdict: "pass",
        rawResponseMeta: metaB,
      });
      const rows = await db
        .select()
        .from(schema.x402DelistingEvents)
        .where(eq(schema.x402DelistingEvents.endpointId, ep.id));
      const payto = rows.filter((r) => r.eventType === "payto_changed");
      assert.equal(payto.length, 1);
      await insertProbeWithTransition(db, {
        endpointId: ep.id,
        method: "GET",
        verdict: "pass",
        rawResponseMeta: metaB,
      });
      const after = await db
        .select()
        .from(schema.x402DelistingEvents)
        .where(eq(schema.x402DelistingEvents.endpointId, ep.id));
      assert.equal(after.filter((r) => r.eventType === "payto_changed").length, 1);
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });

  test("flag off: probes do not add endpoint event rows", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "0";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          source: "circle_discovery",
          resourceKey: "flag0.example/api",
          resourceUrl: "https://flag0.example/api",
          method: "GET",
          network: "eip155:8453",
        })
        .returning();
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "fail" });
      const rows = await db.select().from(schema.x402DelistingEvents);
      assert.equal(rows.length, 0);
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });

  test("flag on: down, then a probe that could not measure, then pass gives recovered, and a later outage gives a second down", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ source: "circle_discovery", resourceKey: "updown.example/api", resourceUrl: "https://updown.example/api", method: "GET", network: "eip155:8453" })
        .returning();
      const meta = { offered: [{ amount: "1", asset: "0xu", network: "eip155:8453", payTo: "0xaaa" }] };
      const run = async (verdict: string, m?: unknown) =>
        insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict, ...(m ? { rawResponseMeta: m } : {}) });
      const count = async (t: string) =>
        (await db.select().from(schema.x402DelistingEvents).where(eq(schema.x402DelistingEvents.endpointId, ep.id))).filter((r) => r.eventType === t).length;
      for (let i = 0; i < 3; i++) await run("fail");
      assert.equal(await count("endpoint_down"), 1);
      await run("unverified");
      await run("pass", meta);
      assert.equal(await count("endpoint_recovered"), 1);
      for (let i = 0; i < 3; i++) await run("fail");
      assert.equal(await count("endpoint_down"), 2);
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });

  test("flag on: a pass whose payTo cannot be read between two readable passes does not hide the change", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events`);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ source: "circle_discovery", resourceKey: "gap.example/api", resourceUrl: "https://gap.example/api", method: "GET", network: "eip155:8453" })
        .returning();
      const m = (payTo: string) => ({ offered: [{ amount: "1", asset: "0xu", network: "eip155:8453", payTo }] });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "pass", rawResponseMeta: m("0xaaa") });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "pass", rawResponseMeta: { offered: [] } });
      await insertProbeWithTransition(db, { endpointId: ep.id, method: "GET", verdict: "pass", rawResponseMeta: m("0xbbb") });
      const rows = await db.select().from(schema.x402DelistingEvents).where(eq(schema.x402DelistingEvents.endpointId, ep.id));
      assert.equal(rows.filter((r) => r.eventType === "payto_changed").length, 1);
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });
}