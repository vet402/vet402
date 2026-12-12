// Pro の外部と自社、表が無いときの not_applied、日次分布、IP を残さないこと。
// Run: TEST_DATABASE_URL=postgres:///vouch_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/weekly-pro-meter.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const IP = "203.0.113.50";

if (!TEST_DB) {
  test("weekly pro meter pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("pro split, not_applied, caller-day distribution, and no stored IP", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const { recordKeylessDecisionCaller } = await import("@/lib/api/weekly-pro-meter");
    const { scheduleKeylessCallerRecord } = await import("@/lib/api/keyless-callers");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");

    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];
    const psql = (file: string) =>
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    const psqlC = (statement: string) =>
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-c", statement], { stdio: "pipe" });

    psqlC(`
      CREATE TABLE IF NOT EXISTS accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL UNIQUE,
        plan text NOT NULL DEFAULT 'free',
        stripe_subscription_id text,
        pro_until timestamptz
      );
      CREATE TABLE IF NOT EXISTS api_keys (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid,
        key_hash text NOT NULL,
        plan text NOT NULL DEFAULT 'free',
        owner_relation text,
        first_used_at timestamptz
      );
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS first_used_at timestamptz;
    `);
    for (const file of [
      "2026-10-07-client-usage-daily.sql",
      "2026-12-07-client-usage-keyed-paid.sql",
      "2026-11-30-paid-check.sql",
      "2026-12-11-ledger-payment-key.sql",
      "2026-12-11-pro-usdc-grants.sql",
      "2026-12-12-keyless-caller-daily.sql",
    ]) {
      psql(file);
    }

    const stamp = Date.now().toString(36);
    const extId = "11111111-1111-4111-8111-111111111111";
    const keyId = "22222222-2222-4222-8222-222222222222";
    const walId = "33333333-3333-4333-8333-333333333333";
    const payers = ["0xext", "0xkey", "0xwal", "0xfee", "0xownfee", "0xold"];
    await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pk-%' AND account_id IN (${extId}::uuid, ${keyId}::uuid, ${walId}::uuid)`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer IN (${sql.join(payers.map((p) => sql`${p}`), sql`, `)})`);
    await db.execute(sql`DELETE FROM api_keys WHERE user_id IN (${extId}::uuid, ${keyId}::uuid, ${walId}::uuid)`);
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${extId}::uuid, ${keyId}::uuid, ${walId}::uuid)`);
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES
        (${extId}::uuid, ${"ext-" + stamp + "@example.com"}, 'free'),
        (${keyId}::uuid, ${"key-" + stamp + "@example.com"}, 'free'),
        (${walId}::uuid, ${"wal-" + stamp + "@example.com"}, 'free')
    `);
    await db.execute(sql`
      INSERT INTO api_keys (user_id, key_hash, owner_relation)
      VALUES (${keyId}::uuid, ${"own-key-" + stamp}, 'self')
    `);
    const pay = async (
      tx: string,
      payer: string,
      amount: string,
      route: string,
      own: boolean,
      at: string,
      paymentKey: string,
    ) => {
      await db.execute(sql`
        INSERT INTO x402_overage_payments
          (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at, payment_key)
        VALUES ('eip155:8453', 'x402', ${payer}, ${amount}, ${tx + stamp}, ${route}, ${own}, ${at}::timestamptz, ${paymentKey + stamp})
      `);
    };
    const grant = async (paymentKey: string, account: string) => {
      await db.execute(sql`
        INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
        VALUES (${paymentKey + stamp}, ${account}::uuid, '2026-12-10T00:00:00Z'::timestamptz, '2027-01-09T00:00:00Z'::timestamptz)
      `);
    };

    const at = new Date("2026-12-12T12:00:00.000Z");
    const weekQuery = { ok: true as const, weekStart: "2026-12-07", weekEnd: "2026-12-14" };
    const before = await loadWeeklyClientUsage(weekQuery, at);
    await pay("tx-ext-", "0xext", "49000000", "pro:usdc-30d", false, "2026-12-10T00:00:00Z", "pk-ext-");
    await pay("tx-key-", "0xkey", "49000000", "pro:usdc-30d", false, "2026-12-10T00:00:00Z", "pk-key-");
    await pay("tx-wal-", "0xwal", "49000000", "pro:usdc-30d", true, "2026-12-10T00:00:00Z", "pk-wal-");
    await pay("tx-fee-", "0xfee", "2000", "paid:check", false, "2026-12-10T00:00:00Z", "pk-fee-");
    await pay("tx-ownfee-", "0xownfee", "2000", "paid:check", true, "2026-12-10T00:00:00Z", "pk-ownfee-");
    await pay("tx-old-", "0xold", "3000", "paid:check", false, "2026-11-15T00:00:00Z", "pk-old-");
    await grant("pk-ext-", extId);
    await grant("pk-key-", keyId);
    await grant("pk-wal-", walId);
    const week = await loadWeeklyClientUsage(weekQuery, at);
    const n = (v: number | "not_applied") => {
      if (v === "not_applied") throw new Error("expected a count");
      return v;
    };
    const big = (v: string | "not_applied") => {
      if (v === "not_applied") throw new Error("expected an amount");
      return BigInt(v);
    };
    assert.equal(n(week.pro.external_new.usdc) - n(before.pro.external_new.usdc), 1);
    assert.equal(n(week.pro.own_new.usdc) - n(before.pro.own_new.usdc), 2);
    assert.equal(n(week.pro.external_active.usdc) - n(before.pro.external_active.usdc), 1);
    assert.equal(n(week.pro.own_active.usdc) - n(before.pro.own_active.usdc), 2);
    assert.equal(big(week.pro.revenue_atomic.usdc_external) - big(before.pro.revenue_atomic.usdc_external), 49000000n);
    assert.equal(big(week.pro.revenue_atomic.usdc_own) - big(before.pro.revenue_atomic.usdc_own), 98000000n);
    assert.equal(big(week.pro.revenue_4w_atomic) - big(before.pro.revenue_4w_atomic), 2000n);
    assert.equal(big(week.pro.revenue_4w_own_atomic) - big(before.pro.revenue_4w_own_atomic), 2000n);
    assert.equal(week.pro.stripe, "not_applied");
    assert.equal(week.pro.external_new.stripe, "not_applied");
    assert.equal(week.pro.own_key, "ok");

    await db.execute(sql`DELETE FROM keyless_decision_caller_days`);
    await db.execute(sql`DELETE FROM keyless_decision_day_salts`);
    const counts = [100, 80, 50, 40, 30, 20, 10, 8, 5, 3, 1];
    for (let i = 0; i < counts.length; i++) {
      await db.execute(sql`
        INSERT INTO keyless_decision_caller_days (day, caller_hash, calls)
        VALUES ('2026-12-14'::date, ${"h" + i}, ${counts[i]!})
      `);
    }
    await db.execute(sql`INSERT INTO keyless_decision_day_salts (day, salt) VALUES ('2026-12-14'::date, ${"ab".repeat(32)})`);
    const dist = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-12-14", weekEnd: "2026-12-21" },
      new Date("2026-12-16T01:00:00.000Z"),
    );
    const readyDaily = dist.keyless_caller_daily;
    if (readyDaily.status !== "ready") throw new Error(`expected ready, got ${readyDaily.status}`);
    assert.deepEqual(readyDaily.top10, { n: 10, p50: 20, p90: 80, max: 100 });
    assert.deepEqual(readyDaily.rank, { "1": 100, "5": 30, "10": 3 });
    assert.deepEqual(readyDaily.callers_at_least, { "100": 1, "50": 3, "30": 5, "20": 6 });
    assert.equal(JSON.stringify(readyDaily).includes(IP), false);

    await db.execute(sql`DELETE FROM keyless_decision_day_salts`);
    await db.execute(sql`DELETE FROM keyless_decision_caller_days`);
    const collecting = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-12-14", weekEnd: "2026-12-21" },
      new Date("2026-12-16T01:00:00.000Z"),
    );
    const collectingDaily = collecting.keyless_caller_daily;
    if (collectingDaily.status !== "collecting") throw new Error(`expected collecting, got ${collectingDaily.status}`);
    assert.equal(collectingDaily.callers_at_least, null);

    t.after(() => {
      try {
        psqlC(
          "ALTER TABLE IF EXISTS x402_overage_payments_pro_meter_hidden RENAME TO x402_overage_payments",
        );
      } catch {
        // 戻し済み
      }
    });
    psqlC("ALTER TABLE x402_overage_payments RENAME TO x402_overage_payments_pro_meter_hidden");
    const hidden = await loadWeeklyClientUsage({ ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" }, at);
    assert.equal(hidden.pro.external_new.usdc, "not_applied");
    assert.equal(hidden.pro.revenue_4w_atomic, "not_applied");
    assert.notEqual(hidden.pro.external_new.usdc, 0);
    psqlC("ALTER TABLE x402_overage_payments_pro_meter_hidden RENAME TO x402_overage_payments");

    psqlC("DROP TABLE keyless_decision_caller_days");
    psqlC("DROP TABLE keyless_decision_day_salts");
    const absent = await loadWeeklyClientUsage({ ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" }, at);
    assert.equal(absent.keyless_caller_daily.status, "not_applied");
    psql("2026-12-12-keyless-caller-daily.sql");

    const emptyRows = rows(await db.execute(sql`SELECT count(*)::int AS n FROM keyless_decision_caller_days`))[0]!;
    await recordKeylessDecisionCaller("unknown", new Date("2026-12-12T03:00:00.000Z"));
    await recordKeylessDecisionCaller(IP, new Date("2026-12-12T03:00:00.000Z"));
    await recordKeylessDecisionCaller(IP, new Date("2026-12-12T04:00:00.000Z"));
    await recordKeylessDecisionCaller(IP, new Date("2026-12-13T04:00:00.000Z"));
    const stored = rows(
      await db.execute(sql`SELECT day::text, caller_hash, calls::int FROM keyless_decision_caller_days ORDER BY day`),
    );
    assert.equal(Number(emptyRows.n) + 2, stored.length);
    assert.equal(stored[0]!.calls, 2);
    assert.equal(stored[1]!.calls, 1);
    assert.notEqual(stored[0]!.caller_hash, stored[1]!.caller_hash);
    const salts = rows(await db.execute(sql`SELECT salt FROM keyless_decision_day_salts`));
    const blob = JSON.stringify({ stored, salts });
    assert.equal(blob.includes(IP), false);
    const cols = rows(
      await db.execute(sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name IN ('keyless_decision_caller_days', 'keyless_decision_day_salts')
      `),
    );
    for (const col of cols) assert.doesNotMatch(String(col.column_name), /ip|addr|agent|ua/i);

    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    t.after(() => setAfterResponseSchedulerForTest(null));
    process.env.PROXY_HEADER_SOURCE = "generic";
    const beforeMonitor = rows(await db.execute(sql`SELECT count(*)::int AS n FROM keyless_decision_caller_days`))[0]!;
    scheduleKeylessCallerRecord(
      new Headers({ "user-agent": "vet402-surface-consistency-canary/1.0", "x-forwarded-for": IP }),
    );
    while (pending.length) await pending.shift()!();
    const afterMonitor = rows(await db.execute(sql`SELECT count(*)::int AS n FROM keyless_decision_caller_days`))[0]!;
    assert.equal(afterMonitor.n, beforeMonitor.n);
  });
}
