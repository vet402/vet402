// WO-2 DB tests: keyless_daily_usage + concurrent cap + paid overage ledger route.
// TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/t_val_wo2_daily
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { rowsOf } from "@/lib/settlements/upsert";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";

  async function migrate() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    for (const f of [
      "2026-11-16-keyless-callers-and-badge-fetches.sql",
      "2026-11-30-paid-check.sql",
      "2026-12-01-keyless-daily-usage.sql",
    ]) {
      await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql", f), "utf8")));
    }
    await db.execute(sql`TRUNCATE keyless_daily_usage`);
    return { db, sql };
  }

  test("flag OFF: HTTP gate does not write keyless_daily_usage", async () => {
    delete process.env.KEYLESS_DAILY_X402;
    const { db, sql } = await migrate();
    const { keylessDailyHttpGate } = await import("@/lib/keyless-daily/gate");
    const { NextRequest } = await import("next/server");
    for (let i = 0; i < 101; i++) {
      const req = new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", {
        headers: { "x-real-ip": "203.0.113.1" },
      });
      const res = await keylessDailyHttpGate(req, {}, "overage:decision", async () => new Response("{}", { status: 200 }));
      assert.equal(res, null);
    }
    const rows = rowsOf<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM keyless_daily_usage`));
    assert.equal(rows[0]!.n, 0);
  });

  test("100 free slots per ip_hash per day, 101st exceeded", async () => {
    process.env.KEYLESS_DAILY_X402 = "1";
    await migrate();
    const { tryConsumeKeylessDailyFreeSlot } = await import("@/lib/keyless-daily/usage");
    const ip = `daily-test-${Date.now()}`;
    for (let i = 0; i < 100; i++) {
      assert.equal(await tryConsumeKeylessDailyFreeSlot(ip, "mcp", "2026-12-01"), "allowed");
    }
    assert.equal(await tryConsumeKeylessDailyFreeSlot(ip, "mcp", "2026-12-01"), "exceeded");
  });

  test("50 concurrent consumers crossing the 100 boundary allow at most 100 total", async () => {
    process.env.KEYLESS_DAILY_X402 = "1";
    const { db, sql } = await migrate();
    const { tryConsumeKeylessDailyFreeSlot } = await import("@/lib/keyless-daily/usage");
    const ip = `concurrent-${Date.now()}`;
    const day = "2026-12-02";
    await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${ip}, ${day}::date, 90)`);
    const outcomes = await Promise.all(
      Array.from({ length: 50 }, () => tryConsumeKeylessDailyFreeSlot(ip, "mcp", day)),
    );
    assert.equal(outcomes.filter((o) => o === "allowed").length, 10);
    assert.equal(outcomes.filter((o) => o === "exceeded").length, 40);
    const rows = rowsOf<{ count: number }>(
      await db.execute(sql`SELECT count FROM keyless_daily_usage WHERE ip_hash = ${ip} AND day = ${day}::date`),
    );
    assert.equal(rows[0]!.count, 100);
  });

  test("overage ledger route is passed through", async () => {
    await migrate();
    const { recordOveragePayment } = await import("@/lib/paid-check/ledger");
    const { OVERAGE_ROUTE_DECISION } = await import("@/lib/keyless-daily/config");
    const tx = `0x${Date.now().toString(16).padStart(64, "a")}`;
    await recordOveragePayment(
      { network: "eip155:8453", rail: "x402", payer: null, amountAtomic: "2000", tx },
      null,
      OVERAGE_ROUTE_DECISION,
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const rows = rowsOf<{ route: string }>(
      await getDb()!.execute(sql`SELECT route FROM x402_overage_payments WHERE tx = ${tx}`),
    );
    assert.equal(rows[0]!.route, "overage:decision");
  });
}