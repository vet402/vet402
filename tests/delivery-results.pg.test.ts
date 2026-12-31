// ============================================================
// /delivery/results の数え方（実 DB）。
// Run: TEST_DATABASE_URL=postgres://localhost/cur_delres npx tsx --test --test-concurrency=2 --test-force-exit tests/delivery-results.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const NOW = new Date("2026-12-31T12:00:00.000Z");
const PERIOD_END = "2026-12-28T00:00:00.000Z";
const PERIOD_START = "2026-11-28T00:00:00.000Z";

if (!TEST_DB) {
  test("delivery-results (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const setup = async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { readDeliveryResults, deliveryResultsApiBody, deliveryResultsHostAggregateSql } = await import("@/lib/delivery/delivery-results");
    const { deliveryResultsPeriod } = await import("@/lib/delivery/delivery-results-window");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints CASCADE`);
    const listing = async (key: string) => {
      const [e] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: key,
          resourceUrl: `https://${key}`,
          method: "GET",
          source: "cdp_bazaar",
          resourceId: createHash("sha256").update(`GET https://${key}`).digest("hex"),
        })
        .returning();
      return e.id;
    };
    const at = (iso: string) => new Date(iso);
    const buy = async (
      endpointId: string,
      when: string,
      http: number | null,
      over: Partial<typeof schema.x402L1Purchases.$inferInsert> = {},
    ) => {
      await db.insert(schema.x402L1Purchases).values({
        id: randomUUID(),
        endpointId,
        status: "settled",
        network: BASE,
        attemptedAt: at(when),
        httpStatusPaid: http,
        payloadNonEmpty: http === null ? null : true,
        ...over,
      });
    };
    const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    return {
      listing,
      buy,
      read: () => readDeliveryResults(db, NOW).then(deliveryResultsApiBody),
      hostRows: () => db.execute(deliveryResultsHostAggregateSql(deliveryResultsPeriod(NOW))).then(rowsOf),
    };
  };

  test("period boundaries: start inclusive, Monday end exclusive; blind and hosts aggregate", async () => {
    const { listing, buy, read, hostRows } = await setup();
    const inHost = await listing("in.example/a");
    const edgeHost = await listing("edge.example/b");
    const blindHost = await listing("blind.example/c");
    const outHost = await listing("out.example/d");
    const multiA = await listing("multi.example/path1");
    const multiB = await listing("multi.example/path2");

    await buy(inHost, PERIOD_START, 200);
    await buy(inHost, "2026-12-27T23:59:59.000Z", 200);
    await buy(edgeHost, PERIOD_END, 200);
    await buy(outHost, "2026-11-27T23:59:59.000Z", 200);
    await buy(blindHost, "2026-12-01T00:00:00.000Z", 200, { blindUntil: new Date("2030-01-01T00:00:00.000Z") });
    await buy(multiA, "2026-12-10T00:00:00.000Z", 200, { network: BASE });
    await buy(multiB, "2026-12-11T00:00:00.000Z", 200, { network: SOL });

    const r = await read();
    assert.equal(r.period_start, PERIOD_START);
    assert.equal(r.period_end, PERIOD_END);
    assert.equal(r.paid_attempts, 4);
    assert.equal(r.delivered, 4);
    const multi = (await hostRows()).find((h) => String(h.host) === "multi.example");
    assert.ok(multi);
    assert.equal(Number(multi!.paid_attempts), 2);
    const chains = (multi!.chains as string[]).map(String).sort();
    assert.deepEqual(chains, [BASE, SOL].sort());
    assert.ok(!(await hostRows()).some((h) => String(h.host) === "blind.example"));
    assert.equal(r.seller_host_count, 2);
  });

  test("19 attempts stay below threshold; 20th enters table; a low-rate host stays unnamed", async () => {
    const { listing, buy, read, hostRows } = await setup();
    const named = await listing("named.example/x");
    const silent = await listing("silent.example/x");
    const tiny = await listing("tiny.example/x");
    for (let i = 0; i < 19; i++) await buy(tiny, new Date(Date.parse("2026-12-01T00:00:00.000Z") + i * 3_600_000).toISOString(), 200);
    for (let i = 0; i < 20; i++) await buy(named, new Date(Date.parse("2026-12-01T01:00:00.000Z") + i * 3_600_000).toISOString(), 200);
    for (let i = 0; i < 25; i++) await buy(silent, new Date(Date.parse("2026-12-01T02:00:00.000Z") + i * 3_600_000).toISOString(), 500);

    const r = await read();
    assert.equal(r.hosts_below_threshold.host_count, 1);
    assert.equal(r.hosts_below_threshold.paid_attempts, 19);
    assert.ok(r.hosts.some((h) => h.host === "named.example"));
    assert.ok(!r.hosts.some((h) => h.host === "silent.example"));
    assert.deepEqual(r.hosts_below_named_rate, { host_count: 1, paid_attempts: 25, delivered: 0 });
    assert.equal(r.hosts.filter((h) => h.host === "named.example").length, 1);
  });

  test("host metrics: median latency, L2 counts, last purchase, blind excluded", async () => {
    const { listing, buy, read } = await setup();
    const host = await listing("metrics.example/x");
    await buy(host, "2026-12-10T00:00:00.000Z", 200, { latencyMs: 100, l2Schema: "match", status: "settled" });
    await buy(host, "2026-12-11T00:00:00.000Z", 200, { latencyMs: 300, l2Schema: "match", status: "settled" });
    await buy(host, "2026-12-12T00:00:00.000Z", 200, { latencyMs: null, l2Schema: "not_checked", status: "settled" });
    await buy(host, "2026-12-13T00:00:00.000Z", 500, { latencyMs: 50, l2Schema: "mismatch", status: "settle_failed" });
    await buy(host, "2026-11-27T23:59:59.000Z", 200, { latencyMs: 900, l2Schema: "match" });
    const blind = await listing("metrics-blind.example/x");
    for (let i = 0; i < 20; i++) {
      await buy(
        blind,
        new Date(Date.parse("2026-12-01T00:00:00.000Z") + i * 3_600_000).toISOString(),
        200,
        { latencyMs: 10, blindUntil: new Date("2030-01-01T00:00:00.000Z") },
      );
    }
    for (let i = 0; i < 19; i++) {
      await buy(
        host,
        new Date(Date.parse("2026-12-01T01:00:00.000Z") + i * 3_600_000).toISOString(),
        200,
        { latencyMs: 200, l2Schema: "no_declaration" },
      );
    }
    const emptyLatency = await listing("metrics-no-latency.example/x");
    for (let i = 0; i < 20; i++) {
      await buy(
        emptyLatency,
        new Date(Date.parse("2026-12-02T00:00:00.000Z") + i * 3_600_000).toISOString(),
        200,
        { latencyMs: null, l2Schema: "match", status: "settled" },
      );
    }

    const r = await read();
    const row = r.hosts.find((h) => h.host === "metrics.example");
    assert.ok(row, "20+ attempts with 80%+ rate");
    assert.equal(row!.paid_latency_median_ms, 200);
    assert.equal(row!.paid_latency_sample_count, 21);
    assert.equal(row!.l2_schema_match_count, 2);
    assert.equal(row!.l2_schema_compared_count, 22);
    assert.equal(row!.last_purchase_at, "2026-12-13T00:00:00.000Z");
    assert.ok(!r.hosts.some((h) => h.host === "metrics-blind.example"));
    const empty = r.hosts.find((h) => h.host === "metrics-no-latency.example");
    assert.ok(empty, "listed host with no latency values");
    assert.equal(empty!.paid_latency_median_ms, null);
    assert.equal(empty!.paid_latency_sample_count, 0);
    assert.equal(empty!.l2_schema_match_count, 20);
  });

  test("period anchor moves on Monday", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { deliveryResultsPeriod } = await import("@/lib/delivery/delivery-results-window");
    const { readDeliveryResults, deliveryResultsApiBody } = await import("@/lib/delivery/delivery-results");
    const before = deliveryResultsPeriod(new Date("2026-12-27T23:00:00.000Z"));
    const after = deliveryResultsPeriod(new Date("2026-12-28T01:00:00.000Z"));
    assert.notEqual(before.periodEnd, after.periodEnd);
    const db = getDb()!;
    const sunday = deliveryResultsApiBody(await readDeliveryResults(db, new Date("2026-12-27T12:00:00.000Z")));
    const monday = deliveryResultsApiBody(await readDeliveryResults(db, new Date("2026-12-28T12:00:00.000Z")));
    assert.equal(sunday.period_end, "2026-12-21T00:00:00.000Z");
    assert.equal(monday.period_end, "2026-12-28T00:00:00.000Z");
  });
}