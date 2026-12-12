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
    const extBId = "44444444-4444-4444-8444-444444444444";
    const extCId = "55555555-5555-4555-8555-555555555555";
    const walBId = "66666666-6666-4666-8666-666666666666";
    const accountIds = [extId, keyId, walId, extBId, extCId, walBId];
    const payers = ["0xext", "0xextb", "0xextc", "0xkey", "0xwal", "0xwalb", "0xfee", "0xfeeb", "0xfeec", "0xownfee", "0xownfeeb", "0xownfeec", "0xold"];
    await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pk-%' AND account_id IN (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer IN (${sql.join(payers.map((p) => sql`${p}`), sql`, `)})`);
    await db.execute(sql`DELETE FROM api_keys WHERE user_id IN (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${sql.join(accountIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES
        (${extId}::uuid, ${"ext-" + stamp + "@example.com"}, 'free'),
        (${keyId}::uuid, ${"key-" + stamp + "@example.com"}, 'free'),
        (${walId}::uuid, ${"wal-" + stamp + "@example.com"}, 'free'),
        (${extBId}::uuid, ${"extb-" + stamp + "@example.com"}, 'free'),
        (${extCId}::uuid, ${"extc-" + stamp + "@example.com"}, 'free'),
        (${walBId}::uuid, ${"walb-" + stamp + "@example.com"}, 'free')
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
        VALUES (${paymentKey + stamp}, ${account}::uuid, '2026-04-08T00:00:00Z'::timestamptz, '2026-05-08T00:00:00Z'::timestamptz)
      `);
    };

    const at = new Date("2026-04-08T12:00:00.000Z");
    const weekQuery = { ok: true as const, weekStart: "2026-04-06", weekEnd: "2026-04-13" };
    const before = await loadWeeklyClientUsage(weekQuery, at);
    await pay("tx-ext-", "0xext", "49000000", "pro:usdc-30d", false, "2026-04-08T00:00:00Z", "pk-ext-");
    await pay("tx-extb-", "0xextb", "49000000", "pro:usdc-30d", false, "2026-04-08T00:00:00Z", "pk-extb-");
    await pay("tx-extc-", "0xextc", "49000000", "pro:usdc-30d", false, "2026-04-08T00:00:00Z", "pk-extc-");
    await pay("tx-key-", "0xkey", "49000000", "pro:usdc-30d", false, "2026-04-08T00:00:00Z", "pk-key-");
    await pay("tx-wal-", "0xwal", "49000000", "pro:usdc-30d", true, "2026-04-08T00:00:00Z", "pk-wal-");
    await pay("tx-walb-", "0xwalb", "49000000", "pro:usdc-30d", true, "2026-04-08T00:00:00Z", "pk-walb-");
    await pay("tx-fee-", "0xfee", "2000", "paid:check", false, "2026-04-08T00:00:00Z", "pk-fee-");
    await pay("tx-feeb-", "0xfeeb", "2000", "paid:check", false, "2026-04-08T00:00:00Z", "pk-feeb-");
    await pay("tx-feec-", "0xfeec", "2000", "paid:check", false, "2026-04-08T00:00:00Z", "pk-feec-");
    await pay("tx-ownfee-", "0xownfee", "2000", "paid:check", true, "2026-04-08T00:00:00Z", "pk-ownfee-");
    await pay("tx-ownfeeb-", "0xownfeeb", "2000", "paid:check", true, "2026-04-08T00:00:00Z", "pk-ownfeeb-");
    await pay("tx-ownfeec-", "0xownfeec", "2000", "paid:check", true, "2026-04-08T00:00:00Z", "pk-ownfeec-");
    await pay("tx-old-", "0xold", "3000", "paid:check", false, "2026-11-15T00:00:00Z", "pk-old-");
    await grant("pk-ext-", extId);
    await grant("pk-extb-", extBId);
    await grant("pk-extc-", extCId);
    await grant("pk-key-", keyId);
    await grant("pk-wal-", walId);
    await grant("pk-walb-", walBId);
    const week = await loadWeeklyClientUsage(weekQuery, at);
    const n = (v: number | string) => {
      if (typeof v !== "number") throw new Error(`expected a count, got ${v}`);
      return v;
    };
    const big = (v: string) => {
      if (!/^-?\d+$/.test(v)) throw new Error(`expected an amount, got ${v}`);
      return BigInt(v);
    };
    assert.equal(n(week.pro.external_new.usdc) - n(before.pro.external_new.usdc), 3);
    assert.equal(n(week.pro.own_new.usdc) - n(before.pro.own_new.usdc), 3);
    assert.equal(n(week.pro.external_active.usdc) - n(before.pro.external_active.usdc), 3);
    assert.equal(n(week.pro.own_active.usdc) - n(before.pro.own_active.usdc), 3);
    assert.equal(big(week.pro.revenue_atomic.usdc_external) - big(before.pro.revenue_atomic.usdc_external), 147000000n);
    assert.equal(big(week.pro.revenue_atomic.usdc_own) - big(before.pro.revenue_atomic.usdc_own), 147000000n);
    assert.equal(big(week.pro.revenue_4w_atomic) - big(before.pro.revenue_4w_atomic), 6000n);
    assert.equal(big(week.pro.revenue_4w_own_atomic) - big(before.pro.revenue_4w_own_atomic), 6000n);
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
    assert.equal(hidden.pro.own_new.usdc, "not_applied");
    assert.equal(hidden.pro.external_active.usdc, "not_applied");
    assert.equal(hidden.pro.revenue_4w_atomic, "not_applied");
    assert.equal(hidden.pro.revenue_4w_own_atomic, "not_applied");
    assert.notEqual(hidden.pro.external_new.usdc, 0);
    assert.notEqual(hidden.pro.external_active.usdc, 0);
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

  test("前日の塩は残さない。回数の行だけで日をまたいだ分布を出す", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const { keylessDecisionCallerHash, recordKeylessDecisionCaller } = await import("@/lib/api/weekly-pro-meter");
    const { purgeExpiredLogs } = await import("@/lib/cron/log-retention");
    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];

    await db.execute(sql`DELETE FROM keyless_decision_caller_days`);
    await db.execute(sql`DELETE FROM keyless_decision_day_salts`);
    const counts = [100, 80, 50, 40, 30, 20, 10, 8, 5, 3, 1];
    for (let i = 0; i < counts.length; i++) {
      await db.execute(sql`
        INSERT INTO keyless_decision_caller_days (day, caller_hash, calls)
        VALUES ('2026-12-14'::date, ${"pm2h" + i}, ${counts[i]!})
      `);
    }
    const fromCounts = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-12-14", weekEnd: "2026-12-21" },
      new Date("2026-12-16T01:00:00.000Z"),
    );
    const counted = fromCounts.keyless_caller_daily;
    if (counted.status !== "ready") throw new Error(`counts without salts: expected ready, got ${counted.status}`);
    assert.equal(counted.observed_from, "2026-12-14");
    assert.equal(counted.top10?.max, 100);

    await db.execute(sql`DELETE FROM keyless_decision_caller_days`);
    await db.execute(sql`DELETE FROM keyless_decision_day_salts`);
    await recordKeylessDecisionCaller(IP, new Date("2026-12-11T03:00:00.000Z"));
    await recordKeylessDecisionCaller(IP, new Date("2026-12-11T04:00:00.000Z"));
    await recordKeylessDecisionCaller(IP, new Date("2026-12-12T04:00:00.000Z"));
    const salts = rows(await db.execute(sql`SELECT day::text AS day, salt FROM keyless_decision_day_salts ORDER BY day`));
    assert.deepEqual(
      salts.map((s) => s.day),
      ["2026-12-12"],
    );
    const stored = rows(
      await db.execute(sql`SELECT day::text AS day, caller_hash, calls::int FROM keyless_decision_caller_days ORDER BY day`),
    );
    assert.equal(stored.length, 2);
    assert.equal(Number(stored[0]!.calls), 2);
    assert.notEqual(keylessDecisionCallerHash(String(salts[0]!.salt), IP), String(stored[0]!.caller_hash));
    const across = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" },
      new Date("2026-12-12T12:00:00.000Z"),
    );
    const dist = across.keyless_caller_daily;
    if (dist.status === "not_applied" || dist.status === "collecting") {
      throw new Error(`expected both days in the distribution, got ${dist.status}`);
    }
    assert.equal(dist.observed_from, "2026-12-11");
    assert.equal(dist.top10?.n, 2);
    assert.equal(dist.top10?.max, 2);

    const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    await db.execute(sql`DELETE FROM keyless_decision_caller_days`);
    await db.execute(sql`DELETE FROM keyless_decision_day_salts`);
    await db.execute(sql`
      INSERT INTO keyless_decision_day_salts (day, salt) VALUES
        (${day(0)}::date, 'aa'),
        (${day(1)}::date, 'bb'),
        (${day(40)}::date, 'cc'),
        (${day(100)}::date, 'dd')
    `);
    await db.execute(sql`
      INSERT INTO keyless_decision_caller_days (day, caller_hash, calls) VALUES
        (${day(1)}::date, 'keep-y', 4),
        (${day(40)}::date, 'keep-40', 5),
        (${day(100)}::date, 'drop-100', 6)
    `);
    await purgeExpiredLogs();
    const leftSalts = rows(await db.execute(sql`SELECT day::text AS day FROM keyless_decision_day_salts ORDER BY day`)).map(
      (s) => s.day,
    );
    const leftDays = rows(
      await db.execute(sql`SELECT day::text AS day FROM keyless_decision_caller_days ORDER BY day`),
    ).map((s) => s.day);
    assert.deepEqual(leftSalts, [day(0)]);
    assert.deepEqual(leftDays, [day(40), day(1)].sort());
  });

  test("財布2の週は Pro の件数と額を伏せ、財布3の週は出す", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const db = getDb()!;
    const week = { ok: true as const, weekStart: "2026-02-02", weekEnd: "2026-02-09" };
    const at = new Date("2026-02-06T00:00:00.000Z");
    const ids = [
      "a1111111-1111-4111-8111-111111111111",
      "a2222222-2222-4222-8222-222222222222",
      "a3333333-3333-4333-8333-333333333333",
      "a4444444-4444-4444-8444-444444444444",
      "a5555555-5555-4555-8555-555555555555",
      "a6666666-6666-4666-8666-666666666666",
    ];
    const cleanup = async () => {
      await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pm2-%'`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer LIKE '0xpm2%'`);
      await db.execute(sql`DELETE FROM api_keys WHERE key_hash LIKE 'pm2-own-%'`);
      await db.execute(sql`DELETE FROM accounts WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    };
    t.after(cleanup);
    await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pm2-%'`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer LIKE '0xpm2%'`);
    await db.execute(sql`DELETE FROM api_keys WHERE key_hash LIKE 'pm2-own-%'`);
    await db.execute(sql`DELETE FROM accounts WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES
        (${ids[0]}::uuid, 'pm2-e1@example.com', 'free'),
        (${ids[1]}::uuid, 'pm2-e2@example.com', 'free'),
        (${ids[2]}::uuid, 'pm2-e3@example.com', 'free'),
        (${ids[3]}::uuid, 'pm2-o1@example.com', 'free'),
        (${ids[4]}::uuid, 'pm2-o2@example.com', 'free'),
        (${ids[5]}::uuid, 'pm2-o3@example.com', 'free')
    `);
    await db.execute(sql`
      INSERT INTO api_keys (user_id, key_hash, owner_relation)
      VALUES (${ids[5]}::uuid, 'pm2-own-key', 'self')
    `);
    const pay = async (payer: string, amount: string, route: string, own: boolean, key: string) => {
      await db.execute(sql`
        INSERT INTO x402_overage_payments
          (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at, payment_key)
        VALUES ('eip155:8453', 'x402', ${payer}, ${amount}, ${"tx-" + key}, ${route}, ${own}, '2026-02-03T00:00:00Z'::timestamptz, ${key})
      `);
    };
    const grant = async (key: string, account: string) => {
      await db.execute(sql`
        INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
        VALUES (${key}, ${account}::uuid, '2026-02-03T00:00:00Z'::timestamptz, '2026-03-05T00:00:00Z'::timestamptz)
      `);
    };
    await pay("0xpm2e1", "49000000", "pro:usdc-30d", false, "pm2-e1");
    await pay("0xpm2e2", "49000000", "pro:usdc-30d", false, "pm2-e2");
    await pay("0xpm2o1", "49000000", "pro:usdc-30d", true, "pm2-o1");
    await pay("0xpm2o2", "49000000", "pro:usdc-30d", true, "pm2-o2");
    await grant("pm2-e1", ids[0]!);
    await grant("pm2-e2", ids[1]!);
    await grant("pm2-o1", ids[3]!);
    await grant("pm2-o2", ids[4]!);
    await pay("0xpm2f1", "2000", "paid:check", false, "pm2-f1");
    await pay("0xpm2f2", "2000", "paid:check", false, "pm2-f2");
    await pay("0xpm2g1", "2000", "paid:check", true, "pm2-g1");
    await pay("0xpm2g2", "2000", "paid:check", true, "pm2-g2");

    const small = await loadWeeklyClientUsage(week, at);
    assert.equal(small.pro_usdc_30d?.withheld, true);
    assert.equal(small.pro.external_new.usdc, "suppressed_lt3");
    assert.equal(small.pro.external_active.usdc, "suppressed_lt3");
    assert.equal(small.pro.own_new.usdc, "suppressed_lt3");
    assert.equal(small.pro.own_active.usdc, "suppressed_lt3");
    assert.equal(small.pro.revenue_atomic.usdc_external, "suppressed_lt3");
    assert.equal(small.pro.revenue_atomic.usdc_own, "suppressed_lt3");
    assert.equal(small.pro.revenue_4w_atomic, "suppressed_lt3");
    assert.equal(small.pro.revenue_4w_own_atomic, "suppressed_lt3");
    assert.equal(small.pro.stripe, "not_applied");
    assert.notEqual(small.pro.external_new.usdc, 0);
    assert.notEqual(small.pro.external_new.usdc, "not_applied");

    await pay("0xpm2e3", "49000000", "pro:usdc-30d", false, "pm2-e3");
    await grant("pm2-e3", ids[2]!);
    const proShown = await loadWeeklyClientUsage(week, at);
    assert.equal(proShown.pro_usdc_30d?.withheld, false);
    assert.equal(proShown.pro_usdc_30d?.purchases, 3);
    assert.equal(proShown.pro.external_new.usdc, 3);
    assert.equal(proShown.pro.external_active.usdc, 3);
    assert.equal(proShown.pro.revenue_atomic.usdc_external, "147000000");
    assert.equal(proShown.pro.own_new.usdc, "suppressed_lt3");
    assert.equal(proShown.pro.revenue_4w_atomic, "suppressed_lt3");

    await pay("0xpm2o3", "49000000", "pro:usdc-30d", false, "pm2-o3");
    await grant("pm2-o3", ids[5]!);
    await pay("0xpm2f3", "2000", "paid:check", false, "pm2-f3");
    await pay("0xpm2g3", "2000", "paid:check", true, "pm2-g3");
    const shown = await loadWeeklyClientUsage(week, at);
    assert.equal(shown.pro.external_new.usdc, 3);
    assert.equal(shown.pro.own_new.usdc, 3);
    assert.equal(shown.pro.own_active.usdc, 3);
    assert.equal(shown.pro.revenue_atomic.usdc_own, "147000000");
    assert.equal(shown.pro.revenue_4w_atomic, "6000");
    assert.equal(shown.pro.revenue_4w_own_atomic, "6000");
    assert.equal(shown.pro.stripe, "not_applied");
  });

  test("鍵なし Pro の購入は USDC の pro に入り、利用収入には入らない", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const { loadWeeklyPro } = await import("@/lib/api/weekly-pro-meter");
    const { PRO_KEYLESS_ROUTE } = await import("@/lib/billing/pro-keyless-plan");
    const db = getDb()!;
    const week = { ok: true as const, weekStart: "2027-06-07", weekEnd: "2027-06-14" };
    const at = new Date("2027-06-10T00:00:00.000Z");
    const ids = [
      "b1111111-1111-4111-8111-111111111111",
      "b2222222-2222-4222-8222-222222222222",
      "b3333333-3333-4333-8333-333333333333",
      "b4444444-4444-4444-8444-444444444444",
      "b5555555-5555-4555-8555-555555555555",
      "b6666666-6666-4666-8666-666666666666",
    ];
    const payers = ["0xpmkle1", "0xpmkle2", "0xpmkle3", "0xpmklo1", "0xpmklo2", "0xpmklo3"];
    const cleanup = async () => {
      await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pmkl-%'`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer LIKE '0xpmkl%'`);
      await db.execute(sql`DELETE FROM accounts WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
    };
    t.after(cleanup);
    await cleanup();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES
        (${ids[0]}::uuid, 'pmkl-e1@example.com', 'free'),
        (${ids[1]}::uuid, 'pmkl-e2@example.com', 'free'),
        (${ids[2]}::uuid, 'pmkl-e3@example.com', 'free'),
        (${ids[3]}::uuid, 'pmkl-o1@example.com', 'free'),
        (${ids[4]}::uuid, 'pmkl-o2@example.com', 'free'),
        (${ids[5]}::uuid, 'pmkl-o3@example.com', 'free')
    `);
    const pay = async (payer: string, own: boolean, key: string) => {
      await db.execute(sql`
        INSERT INTO x402_overage_payments
          (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at, payment_key)
        VALUES (
          'eip155:8453', 'x402', ${payer}, '49000000', ${"tx-" + key}, ${PRO_KEYLESS_ROUTE}, ${own},
          '2027-06-09T00:00:00Z'::timestamptz, ${key}
        )
      `);
    };
    const grant = async (key: string, account: string) => {
      await db.execute(sql`
        INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
        VALUES (${key}, ${account}::uuid, '2027-06-09T00:00:00Z'::timestamptz, '2027-07-09T00:00:00Z'::timestamptz)
      `);
    };

    const empty = await loadWeeklyClientUsage(week, at);
    assert.equal(empty.pro.external_new.usdc, 0);
    assert.equal(empty.pro.own_new.usdc, 0);
    assert.equal(empty.pro.external_active.usdc, 0);
    assert.equal(empty.pro.revenue_4w_atomic, "0");
    assert.equal(empty.pro.revenue_4w_own_atomic, "0");

    await pay(payers[0]!, false, "pmkl-e1");
    await pay(payers[1]!, false, "pmkl-e2");
    await pay(payers[3]!, true, "pmkl-o1");
    await pay(payers[4]!, true, "pmkl-o2");
    const small = await loadWeeklyClientUsage(week, at);
    assert.equal(small.pro.external_new.usdc, "suppressed_lt3");
    assert.equal(small.pro.own_new.usdc, "suppressed_lt3");
    assert.notEqual(small.pro.external_new.usdc, 0);
    assert.notEqual(small.pro.external_new.usdc, "not_applied");
    assert.equal(small.pro.revenue_4w_atomic, "0");
    assert.equal(small.pro.revenue_4w_own_atomic, "0");
    assert.equal(small.pro_usdc_30d?.from_keyless.withheld, true);
    assert.equal(small.pro_usdc_30d?.from_keyless.purchases, null);

    await pay(payers[2]!, false, "pmkl-e3");
    await pay(payers[5]!, true, "pmkl-o3");
    const counted = await loadWeeklyClientUsage(week, at);
    assert.equal(counted.pro.external_new.usdc, 3);
    assert.equal(counted.pro.own_new.usdc, 3);
    assert.equal(counted.pro.revenue_atomic.usdc_external, "147000000");
    assert.equal(counted.pro.revenue_atomic.usdc_own, "147000000");
    assert.equal(counted.pro.revenue_4w_atomic, "0");
    assert.equal(counted.pro.revenue_4w_own_atomic, "0");
    assert.equal(counted.pro_usdc_30d?.from_keyless.purchases, 3);
    assert.equal(counted.pro_usdc_30d?.from_keyless.amount_atomic, "147000000");
    assert.equal(counted.pro_usdc_30d?.purchases, 0);

    await grant("pmkl-e1", ids[0]!);
    await grant("pmkl-e2", ids[1]!);
    await grant("pmkl-e3", ids[2]!);
    await grant("pmkl-o1", ids[3]!);
    await grant("pmkl-o2", ids[4]!);
    await grant("pmkl-o3", ids[5]!);
    const active = await loadWeeklyClientUsage(week, at);
    assert.equal(active.pro.external_active.usdc, 3);
    assert.equal(active.pro.own_active.usdc, 3);
    assert.equal(active.pro.revenue_4w_atomic, "0");

    const transactional = db as unknown as {
      transaction: <T>(
        fn: (tx: Parameters<typeof loadWeeklyPro>[0]) => Promise<T>,
      ) => Promise<T>;
    };
    await transactional.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE pro_usdc_grants RENAME TO pro_usdc_grants_pmkl_hidden`);
      try {
        const missing = await loadWeeklyPro(tx, week.weekStart, week.weekEnd);
        assert.equal(missing.external_new.usdc, 3);
        assert.equal(missing.own_new.usdc, 3);
        assert.equal(missing.external_active.usdc, "not_applied");
        assert.equal(missing.own_active.usdc, "not_applied");
        assert.equal(missing.revenue_4w_atomic, "0");
        assert.notEqual(missing.external_active.usdc, 0);
      } finally {
        await tx.execute(sql`ALTER TABLE pro_usdc_grants_pmkl_hidden RENAME TO pro_usdc_grants`);
      }
    });
  });

  test("経路の片方が3未満なら合算も伏せ、self を経路からも除き、足し引きで戻らない", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const { PRO_KEYLESS_ROUTE } = await import("@/lib/billing/pro-keyless-plan");
    const { PRO_USDC_ROUTE } = await import("@/lib/billing/pro-usdc-plan");
    const db = getDb()!;
    const price = 49000000n;
    let seq = 0;
    const uuid = () => {
      seq += 1;
      return `c4a40000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
    };
    const cleanup = async () => {
      await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pm4-%'`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer LIKE '0xpm4%'`);
      await db.execute(sql`DELETE FROM api_keys WHERE key_hash LIKE 'pm4-%'`);
      await db.execute(sql`DELETE FROM accounts WHERE email LIKE 'pm4-%@example.com'`);
    };
    t.after(cleanup);
    await cleanup();

    const published = (usage: Awaited<ReturnType<typeof loadWeeklyClientUsage>>): bigint[] => {
      const out: bigint[] = [];
      const take = (v: unknown) => {
        if (typeof v === "number" && Number.isFinite(v)) out.push(BigInt(Math.trunc(v)));
        else if (typeof v === "string" && /^-?\d+$/.test(v)) out.push(BigInt(v));
      };
      const path = usage.pro_usdc_30d;
      take(path?.purchases);
      take(path?.amount_atomic);
      take(path?.from_keyless.purchases);
      take(path?.from_keyless.amount_atomic);
      take(usage.pro.external_new.usdc);
      take(usage.pro.external_active.usdc);
      take(usage.pro.own_new.usdc);
      take(usage.pro.own_active.usdc);
      take(usage.pro.revenue_atomic.usdc_external);
      take(usage.pro.revenue_atomic.usdc_own);
      take(usage.pro.revenue_4w_atomic);
      take(usage.pro.revenue_4w_own_atomic);
      return out;
    };
    const recovered = (nums: readonly bigint[], secret: bigint) => {
      for (const n of nums) if (n === secret) return true;
      for (let i = 0; i < nums.length; i++) {
        for (let j = 0; j < nums.length; j++) {
          if (nums[i]! + nums[j]! === secret) return true;
          if (i !== j && nums[i]! - nums[j]! === secret) return true;
        }
      }
      return false;
    };

    const cases: {
      name: string;
      weekStart: string;
      keyed: number;
      keyless: number;
      selfOn: "none" | "keyed" | "keyless";
      selfCount: number;
      hiddenRoute: "keyed" | "keyless";
      hiddenCount: number;
    }[] = [
      { name: "keyed3-keyless1", weekStart: "2026-05-04", keyed: 3, keyless: 1, selfOn: "none", selfCount: 0, hiddenRoute: "keyless", hiddenCount: 1 },
      { name: "keyed1-keyless3", weekStart: "2026-05-11", keyed: 1, keyless: 3, selfOn: "none", selfCount: 0, hiddenRoute: "keyed", hiddenCount: 1 },
      { name: "keyed3-keyless1-self", weekStart: "2026-05-18", keyed: 3, keyless: 1, selfOn: "keyed", selfCount: 3, hiddenRoute: "keyless", hiddenCount: 1 },
      { name: "keyed1-keyless3-self", weekStart: "2026-05-25", keyed: 1, keyless: 3, selfOn: "keyless", selfCount: 3, hiddenRoute: "keyed", hiddenCount: 1 },
      { name: "keyless-padded-by-self", weekStart: "2026-06-01", keyed: 3, keyless: 2, selfOn: "keyless", selfCount: 1, hiddenRoute: "keyless", hiddenCount: 2 },
    ];

    for (const spec of cases) {
      const weekEndDate = new Date(`${spec.weekStart}T00:00:00.000Z`);
      weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 7);
      const weekEnd = weekEndDate.toISOString().slice(0, 10);
      const settled = new Date(`${spec.weekStart}T00:00:00.000Z`);
      settled.setUTCDate(settled.getUTCDate() + 2);
      const until = new Date(`${weekEnd}T00:00:00.000Z`);
      until.setUTCDate(until.getUTCDate() + 1);
      const at = settled.toISOString();
      const periodEnd = until.toISOString();
      let n = 0;
      const place = async (route: string, self: boolean) => {
        n += 1;
        const id = uuid();
        const key = `pm4-${spec.name}-${n}`;
        const payer = `0xpm4${spec.name}${n}`;
        await db.execute(sql`
          INSERT INTO accounts (id, email, plan) VALUES (${id}::uuid, ${"pm4-" + id + "@example.com"}, 'free')
        `);
        if (self) {
          await db.execute(sql`
            INSERT INTO api_keys (user_id, key_hash, owner_relation) VALUES (${id}::uuid, ${"pm4-" + key}, 'self')
          `);
        }
        await db.execute(sql`
          INSERT INTO x402_overage_payments
            (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at, payment_key)
          VALUES ('eip155:8453', 'x402', ${payer}, '49000000', ${"tx-" + key}, ${route}, false, ${at}::timestamptz, ${key})
        `);
        await db.execute(sql`
          INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
          VALUES (${key}, ${id}::uuid, ${at}::timestamptz, ${periodEnd}::timestamptz)
        `);
      };
      for (let i = 0; i < spec.keyed; i++) await place(PRO_USDC_ROUTE, false);
      for (let i = 0; i < spec.keyless; i++) await place(PRO_KEYLESS_ROUTE, false);
      for (let i = 0; i < spec.selfCount; i++) {
        await place(spec.selfOn === "keyless" ? PRO_KEYLESS_ROUTE : PRO_USDC_ROUTE, true);
      }

      const usage = await loadWeeklyClientUsage(
        { ok: true, weekStart: spec.weekStart, weekEnd },
        new Date(at),
      );
      const path = usage.pro_usdc_30d;
      if (!path) throw new Error(`${spec.name}: pro_usdc_30d missing`);
      if (spec.hiddenRoute === "keyless") {
        assert.equal(path.purchases, spec.keyed, spec.name);
        assert.equal(path.withheld, false, spec.name);
        assert.equal(path.from_keyless.purchases, null, spec.name);
        assert.equal(path.from_keyless.withheld, true, spec.name);
      } else {
        assert.equal(path.from_keyless.purchases, spec.keyless, spec.name);
        assert.equal(path.from_keyless.withheld, false, spec.name);
        assert.equal(path.purchases, null, spec.name);
        assert.equal(path.withheld, true, spec.name);
      }
      assert.equal(usage.pro.external_new.usdc, "suppressed_lt3", spec.name);
      assert.equal(usage.pro.external_active.usdc, "suppressed_lt3", spec.name);
      assert.equal(usage.pro.revenue_atomic.usdc_external, "suppressed_lt3", spec.name);
      if (spec.selfCount >= 3) {
        assert.equal(usage.pro.own_new.usdc, spec.selfCount, spec.name);
        assert.equal(usage.pro.revenue_atomic.usdc_own, (price * BigInt(spec.selfCount)).toString(), spec.name);
      }
      const nums = published(usage);
      const hiddenCount = BigInt(spec.hiddenCount);
      const hiddenAmount = price * hiddenCount;
      assert.equal(recovered(nums, hiddenCount), false, `${spec.name} count ${nums.join(",")}`);
      assert.equal(recovered(nums, hiddenAmount), false, `${spec.name} amount ${nums.join(",")}`);
    }
  });

  test("同じ payer の両経路は口座の数だけ有効で、同じ口座の付与2行は1である", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const { PRO_KEYLESS_ROUTE } = await import("@/lib/billing/pro-keyless-plan");
    const { PRO_USDC_ROUTE } = await import("@/lib/billing/pro-usdc-plan");
    const db = getDb()!;
    const cleanup = async () => {
      await db.execute(sql`DELETE FROM pro_usdc_grants WHERE payment_key LIKE 'pm5-%'`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE payer LIKE '0xpm5%'`);
      await db.execute(sql`DELETE FROM accounts WHERE email LIKE 'pm5-%@example.com'`);
    };
    t.after(cleanup);
    await cleanup();
    let seq = 0;
    const uuid = () => {
      seq += 1;
      return `c5a50000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;
    };
    const account = async () => {
      const id = uuid();
      await db.execute(sql`
        INSERT INTO accounts (id, email, plan) VALUES (${id}::uuid, ${"pm5-" + id + "@example.com"}, 'free')
      `);
      return id;
    };
    const pay = async (payer: string, route: string, key: string, accountId: string, at: string, until: string) => {
      await db.execute(sql`
        INSERT INTO x402_overage_payments
          (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at, payment_key)
        VALUES ('eip155:8453', 'x402', ${payer}, '49000000', ${"tx-" + key}, ${route}, false, ${at}::timestamptz, ${key})
      `);
      await db.execute(sql`
        INSERT INTO pro_usdc_grants (payment_key, account_id, granted_at, period_end)
        VALUES (${key}, ${accountId}::uuid, ${at}::timestamptz, ${until}::timestamptz)
      `);
    };
    const window = (weekStart: string) => {
      const end = new Date(`${weekStart}T00:00:00.000Z`);
      end.setUTCDate(end.getUTCDate() + 7);
      const settled = new Date(`${weekStart}T00:00:00.000Z`);
      settled.setUTCDate(settled.getUTCDate() + 2);
      const until = new Date(end);
      until.setUTCDate(until.getUTCDate() + 1);
      return { weekEnd: end.toISOString().slice(0, 10), at: settled.toISOString(), until: until.toISOString() };
    };

    const both = window("2026-07-06");
    const shared = "0xpm5shared";
    const sharedKeyed = await account();
    const sharedKeyless = await account();
    await pay(shared, PRO_USDC_ROUTE, "pm5-shared-keyed", sharedKeyed, both.at, both.until);
    await pay(shared, PRO_KEYLESS_ROUTE, "pm5-shared-keyless", sharedKeyless, both.at, both.until);
    for (const [payer, route, key] of [
      ["0xpm5k2", PRO_USDC_ROUTE, "pm5-k2"],
      ["0xpm5k3", PRO_USDC_ROUTE, "pm5-k3"],
      ["0xpm5l2", PRO_KEYLESS_ROUTE, "pm5-l2"],
      ["0xpm5l3", PRO_KEYLESS_ROUTE, "pm5-l3"],
    ] as const) {
      await pay(payer, route, key, await account(), both.at, both.until);
    }
    const mixed = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-07-06", weekEnd: both.weekEnd },
      new Date(both.at),
    );
    assert.equal(mixed.pro_usdc_30d?.purchases, 3);
    assert.equal(mixed.pro_usdc_30d?.from_keyless.purchases, 3);
    assert.equal(mixed.pro.external_new.usdc, 6);
    assert.equal(mixed.pro.external_active.usdc, 6);
    assert.equal(mixed.pro.revenue_4w_atomic, "0");

    const ext = window("2026-07-13");
    const extended = await account();
    await pay("0xpm5ext", PRO_USDC_ROUTE, "pm5-ext-1", extended, ext.at, ext.until);
    await pay("0xpm5ext", PRO_USDC_ROUTE, "pm5-ext-2", extended, ext.at, ext.until);
    await pay("0xpm5eb", PRO_USDC_ROUTE, "pm5-ext-b", await account(), ext.at, ext.until);
    await pay("0xpm5ec", PRO_USDC_ROUTE, "pm5-ext-c", await account(), ext.at, ext.until);
    const doubled = await loadWeeklyClientUsage(
      { ok: true, weekStart: "2026-07-13", weekEnd: ext.weekEnd },
      new Date(ext.at),
    );
    assert.equal(doubled.pro_usdc_30d?.purchases, 4);
    assert.equal(doubled.pro_usdc_30d?.from_keyless.purchases, 0);
    assert.equal(doubled.pro.external_new.usdc, 4);
    assert.equal(doubled.pro.external_active.usdc, 3);
    assert.notEqual(doubled.pro.external_active.usdc, 4);
  });
}
