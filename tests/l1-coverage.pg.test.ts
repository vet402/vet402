// 記録を切らさない購入の枠（l1-coverage.ts）の Postgres 試験: 選び方・上限・重複・停止・残高・既定 off。
// TEST_DATABASE_URL=postgres://localhost/<db> npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-coverage.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FUNDED = async () => 10_000_000_000n;
const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const BASE = "eip155:8453";
const ARB = "eip155:42161";

if (!TEST_DB) {
  test("l1 coverage pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("coverage run", async (t) => {
    const KEYS = ["OBSERVATORY_L1_ENABLED", "OBSERVATORY_WALLET_PRIVATE_KEY", "L1_COVERAGE_MAX_PER_DAY", "L1_COVERAGE_MAX_USD_PER_DAY", "L1_COVERAGE_ASKED_HOSTS", "L1_REFRESH_MAX_PER_DAY", "L1_REFRESH_MAX_USD_PER_DAY", "BLIND_PURCHASES_ENABLED", "HIDDEN_SAMPLE_SHARE", "OBSERVATORY_BLIND_WALLET_PRIVATE_KEY", "OBSERVATORY_ARBITRUM_L1_ENABLED", "ARBITRUM_RPC_URL", "OBSERVATORY_SELLER_RETEST_ENABLED"] as const;
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    const { runL1Batch, publicL1Summary } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    t.after(async () => {
      for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      await setSpendingHalt({ enabled: false, reason: "test end", updatedBy: "test" });
    });

    type Listing = { url: string; payTo: string; amount: string; payers?: number; wallAmount?: string; method?: "GET" | "POST" };
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
    const pay = (i: number) => `0x${(i + 90).toString(16).padStart(4, "0").repeat(10)}`;
    const L = (k: string, i: number, o: Partial<Listing> = {}): Listing => ({ url: `https://api.coverage-${k}.example/x`, payTo: pay(i), amount: "10000", payers: 0, ...o });

    const wallFor = (listings: Listing[], onSigned?: (u: string) => void) => {
      const map = new Map(listings.map((l) => [l.url, l]));
      const signed: string[] = [];
      const seen: string[] = [];
      const fetchImpl = async (u: string, init?: RequestInit) => {
        const l = map.get(u);
        if (!l) return new Response("nope", { status: 404 });
        const headers = new Headers(init?.headers);
        if (!(headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT"))) {
          seen.push(u);
          return new Response(
            JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: BASE, amount: l.wallAmount ?? l.amount, asset: BASE_USDC, payTo: l.payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }] }),
            { status: 402, headers: { "content-type": "application/json" } },
          );
        }
        signed.push(u);
        onSigned?.(u);
        const tx = `0x${(signed.length + Math.floor(Math.random() * 1e9)).toString(16).padStart(64, "0")}`;
        return new Response(JSON.stringify({ data: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json", "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction: tx, network: BASE, payer: "0x0000000000000000000000000000000000000001" })).toString("base64") },
        });
      };
      return { fetchImpl, signed, seen };
    };

    async function seed(listings: Listing[]) {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily, host_lookup_daily`);
      await syncCatalog({
        fetchResult: {
          items: listings.map((l) => parseCatalogItem({
            resource: l.url,
            accepts: [{ amount: l.amount, asset: BASE_USDC, network: BASE, payTo: l.payTo }],
            extensions: { bazaar: { info: { input: { method: l.method ?? "GET" } } } },
            quality: { l30DaysTotalCalls: 10, l30DaysUniquePayers: l.payers ?? 0 },
          })),
          totalCount: listings.length, fetchedCount: listings.length, complete: true,
        },
        today: "2026-12-26",
      });
      await runL0ProbeBatch({ limit: 100, concurrency: 4, fetchImpl: wallFor(listings.map((l) => ({ ...l, wallAmount: undefined }))).fetchImpl });
      await db.execute(sql`UPDATE x402_endpoints SET first_seen_at = now() - interval '40 days'`);
    }
    const idOf = async (l: Listing) => String(rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${l.url}`))[0]?.id);
    type Past = { daysAgo: number; network?: string; delivered?: boolean; blind?: boolean; selection?: string; group?: string; spent?: string; status?: string };
    async function past(l: Listing, p: Past) {
      const ok = p.delivered ?? true;
      const meta = p.selection ? JSON.stringify({ selection: p.selection, coverageGroup: p.group }) : null;
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, payer, network, asset, pay_to, amount_units, spent_units, http_status_paid, payload_non_empty, attempted_at, blind_until, raw_response_meta)
        VALUES (${await idOf(l)}::uuid, ${p.status ?? (ok ? "settled" : "settle_failed")}, 'seed', ${p.network ?? BASE}, ${BASE_USDC}, ${l.payTo}, ${l.amount}, ${p.spent ?? l.amount},
                ${ok ? 200 : 500}, ${ok}, now() - make_interval(secs => ${p.daysAgo * 86400}), ${p.blind ? sql`now() + interval '9 days'` : sql`NULL`}, ${meta}::jsonb)`);
    }
    async function asked(l: Listing, dayOffsets: number[], kind = "other", count = 1) {
      for (const d of dayOffsets) {
        await db.execute(sql`INSERT INTO host_lookup_daily (day, host, caller_kind, count) VALUES ((now() AT TIME ZONE 'utc')::date - ${d}::int, ${new URL(l.url).hostname}, ${kind}, ${count})`);
      }
    }
    const run = (w: ReturnType<typeof wallFor>, o: Record<string, unknown> = {}) =>
      runL1Batch({ onlyCoverage: true, getPayerUsdcBalance: FUNDED, fetchImpl: w.fetchImpl, batchBudgetMs: 200_000, ...o });
    const names = (urls: string[]) => urls.map((u) => /coverage-([^.]+)\./.exec(u)![1]);

    t.beforeEach(async () => {
      for (const k of KEYS) delete process.env[k];
      process.env.OBSERVATORY_L1_ENABLED = "true";
      process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
      process.env.L1_COVERAGE_MAX_PER_DAY = "120";
      process.env.L1_COVERAGE_MAX_USD_PER_DAY = "1.00";
      await setSpendingHalt({ enabled: false, reason: "test", updatedBy: "test" });
    });

    await t.test("records delivered 25 to 30 days ago are bought again; younger, older and recently tried ones are left", async () => {
      const due = L("due", 1), edge = L("edge", 2), young = L("young", 3), old = L("old", 4), tried = L("tried", 5), hidden = L("hidden", 6), arb = L("arb", 7), noNet = L("nonet", 8), failed = L("failed", 9);
      const all = [due, edge, young, old, tried, hidden, arb, noNet, failed];
      await seed(all);
      await past(due, { daysAgo: 26 });
      await past(edge, { daysAgo: 29.9 });
      await past(young, { daysAgo: 24.9 });
      await past(old, { daysAgo: 30.1 });
      await past(tried, { daysAgo: 27 });
      await past(tried, { daysAgo: 3, delivered: false });
      await past(hidden, { daysAgo: 27, blind: true });
      await past(arb, { daysAgo: 27, network: ARB });
      await past(noNet, { daysAgo: 27 });
      await past(noNet, { daysAgo: 1, network: "", delivered: false, spent: "0" });
      await past(failed, { daysAgo: 27, delivered: false });
      const w = wallFor(all);
      const s = await run(w);
      assert.deepEqual(names(w.signed).sort(), ["arb", "due", "edge"]);
      assert.deepEqual(s.coverage?.candidates, { expiring: 3, asked: 0, popular: 0 });
      assert.equal(s.coverage?.paid, 3);
      assert.equal(s.primaryFetchMs, null, "no other lane is read");
      const meta = rows(await db.execute(sql`SELECT raw_response_meta->>'selection' AS s, raw_response_meta->>'coverageGroup' AS g, network FROM x402_l1_purchases WHERE attempted_at > now() - interval '1 hour'`));
      assert.deepEqual(meta.map((m) => [m.s, m.g, m.network]), Array(3).fill(["coverage", "expiring", BASE]));
      assert.ok(!("coverage" in publicL1Summary(s)), "the breakdown stays out of the public summary");
      const again = wallFor(all);
      await run(again);
      assert.deepEqual(again.signed, [], "a second run buys nothing twice");
    });

    await t.test("order: expiring first, asked hosts inside it, then asked, then popular", async () => {
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      const p5 = L("p5", 1, { payers: 5 }), p9 = L("p9", 2, { payers: 9 }), p4 = L("p4", 3, { payers: 4 });
      const exp = L("exp", 4, { payers: 50 }), expAsked = L("expasked", 5), ask = L("ask", 6);
      const oneDay = L("oneday", 7), mine = L("mine", 8), stale = L("stale", 9);
      const all = [p5, p9, p4, exp, expAsked, ask, oneDay, mine, stale];
      await seed(all);
      await past(exp, { daysAgo: 26 });
      await past(expAsked, { daysAgo: 26 });
      await asked(expAsked, [0, 1]);
      await asked(ask, [2, 5], "mcp");
      await asked(oneDay, [1], "other", 5000);
      await asked(mine, [1, 2, 3], "self");
      await asked(stale, [14, 15]);
      const w = wallFor(all);
      const s = await run(w);
      assert.deepEqual(names(w.signed), ["expasked", "exp", "ask", "p9", "p5"]);
      assert.deepEqual(s.coverage?.candidates, { expiring: 2, asked: 1, popular: 2 });
    });

    await t.test("asked hosts are not used unless the switch is on, nor in their first 7 days in the catalog", async () => {
      const a = L("ask", 1), young = L("young", 2);
      await seed([a, young]);
      await asked(a, [0, 1]);
      await asked(young, [0, 1]);
      await db.execute(sql`UPDATE x402_endpoints SET first_seen_at = now() - interval '6 days' WHERE resource_url = ${young.url}`);
      const off = wallFor([a, young]);
      await db.execute(sql`ALTER TABLE host_lookup_daily RENAME TO host_lookup_daily_away`);
      try {
        const s = await run(off);
        assert.equal(s.coverage?.readFailed, false, "with the switch off the table is not read");
      } finally {
        await db.execute(sql`ALTER TABLE host_lookup_daily_away RENAME TO host_lookup_daily`);
      }
      assert.deepEqual(off.signed, []);
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      const on = wallFor([a, young]);
      await run(on);
      assert.deepEqual(names(on.signed), ["ask"]);
    });

    await t.test("a listing with three settled purchases is bought again before 30 days", async () => {
      // 成熟した出品は既定の重複の窓が 30 日。この枠の窓（25 日）で予約しないと、窓を出るまで買えない。
      const m = L("mature", 1);
      await seed([m]);
      for (const d of [55, 40, 26]) await past(m, { daysAgo: d });
      const w = wallFor([m]);
      await run(w);
      assert.deepEqual(names(w.signed), ["mature"]);
    });

    await t.test("price: $0.05 is the most, both in the catalog and in the 402", async () => {
      const at = L("at", 1, { amount: "50000" }), over = L("over", 2, { amount: "50001" }), lies = L("lies", 3, { amount: "50000", wallAmount: "50001" });
      const all = [at, over, lies];
      await seed(all);
      for (const l of all) await past(l, { daysAgo: 26 });
      const w = wallFor(all);
      await run(w);
      assert.deepEqual(names(w.signed), ["at"]);
      assert.ok(!names(w.seen).includes("over"));
      assert.ok(names(w.seen).includes("lies"), "the 402 was read and refused before signing");
    });

    await t.test("per seller: 10 purchases and $0.25 in 30 days for one pay_to across hosts and for one registered domain", async () => {
      const same = Array.from({ length: 13 }, (_, i) => L(`same${i}`, 1, { amount: "1000" }));
      const dom = Array.from({ length: 13 }, (_, i) => ({ ...L("dom", 20 + i, { amount: "1000" }), url: `https://h${i}.coverage-dom.example/x` }));
      const money = Array.from({ length: 7 }, (_, i) => L(`money${i}`, 2, { amount: "50000" }));
      const all = [...same, ...dom, ...money];
      await seed(all);
      for (const l of all) await past(l, { daysAgo: 26 });
      await past(same[0], { daysAgo: 28, selection: "coverage", group: "expiring" });
      const w = wallFor(all);
      await run(w);
      const n = names(w.signed);
      assert.equal(n.filter((x) => x.startsWith("same")).length, 9, "one earlier purchase of this lane counts");
      assert.equal(n.filter((x) => x === "dom").length, 10);
      assert.equal(n.filter((x) => x.startsWith("money")).length, 5, "$0.25");
    });

    await t.test("new listings of one host stop at 5", async () => {
      const many = Array.from({ length: 8 }, (_, i) => ({ ...L("host", 1 + i, { payers: 9 }), url: `https://api.coverage-host.example/x${i}` }));
      await seed(many);
      const w = wallFor(many);
      await run(w);
      assert.equal(w.signed.length, 5);
    });

    await t.test("day limits hold in the run and are read back from the ledger, in-flight rows included", async () => {
      const all = Array.from({ length: 6 }, (_, i) => L(`day${i}`, 1 + i));
      const prior = L("prior", 40);
      await seed([...all, prior]);
      for (const l of all) await past(l, { daysAgo: 26 });
      process.env.L1_COVERAGE_MAX_PER_DAY = "4";
      await past(prior, { daysAgo: 0, selection: "coverage", group: "expiring", status: "in_flight", delivered: false });
      const w = wallFor(all);
      const s = await run(w);
      assert.equal(w.signed.length, 3);
      assert.equal(s.coverage?.usedTodayPaid, 1);
      const w2 = wallFor(all);
      await run(w2);
      assert.equal(w2.signed.length, 0, "the count is spent");
      process.env.L1_COVERAGE_MAX_PER_DAY = "120";
      process.env.L1_COVERAGE_MAX_USD_PER_DAY = "0.05";
      const w3 = wallFor(all);
      await run(w3);
      assert.equal(w3.signed.length, 1, "four purchases of $0.01 leave $0.01 of $0.05");
    });

    await t.test("one run pays 30 at most and unsigned refusals do not use up those places", async () => {
      const bad = Array.from({ length: 6 }, (_, i) => L(`bad${i}`, 1 + i, { amount: "1000", wallAmount: "60000", payers: 100 }));
      const good = Array.from({ length: 34 }, (_, i) => L(`good${i}`, 20 + i, { amount: "1000" }));
      await seed([...bad, ...good]);
      for (const l of [...bad, ...good]) await past(l, { daysAgo: 26 });
      const w = wallFor([...bad, ...good]);
      const s = await run(w);
      assert.equal(names(w.seen).filter((x) => x.startsWith("bad")).length, 6, "the refusals were at the front");
      assert.equal(w.signed.length, 30);
      assert.equal(s.coverage?.paid, 30);
    });

    await t.test("a purchase made by another run after the read is not repeated", async () => {
      const a = L("first", 1, { payers: 9 }), b = L("second", 2, { payers: 5 });
      await seed([a, b]);
      await past(a, { daysAgo: 26 });
      await past(b, { daysAgo: 26 });
      const w = wallFor([a, b]);
      const inner = w.fetchImpl;
      let done = false;
      w.fetchImpl = async (u: string, init?: RequestInit) => {
        if (u === b.url && !done) {
          done = true;
          await past(b, { daysAgo: 0 });
        }
        return inner(u, init);
      };
      await run(w);
      assert.deepEqual(names(w.signed), ["first"]);
    });

    await t.test("a run that dies after the reservation leaves a row that blocks the same listing", async () => {
      const a = L("crash", 1);
      await seed([a]);
      await past(a, { daysAgo: 26 });
      await past(a, { daysAgo: 0.05, selection: "coverage", group: "expiring", status: "in_flight", delivered: false });
      const w = wallFor([a]);
      await run(w);
      assert.deepEqual(w.signed, []);
    });

    await t.test("off, halted and unfunded: no signature and no row", async () => {
      const a = L("quiet", 1);
      await seed([a]);
      await past(a, { daysAgo: 26 });
      const count = async () => Number(rows(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases`))[0].n);
      delete process.env.L1_COVERAGE_MAX_USD_PER_DAY;
      const off = wallFor([a]);
      const s0 = await run(off);
      assert.equal(s0.disabledReason, "coverage_off");
      assert.deepEqual([off.seen, off.signed], [[], []]);
      process.env.L1_COVERAGE_MAX_USD_PER_DAY = "1";
      await setSpendingHalt({ enabled: true, reason: "test", updatedBy: "test" });
      const halted = wallFor([a]);
      const s1 = await run(halted);
      assert.equal(s1.halted, true);
      assert.deepEqual([halted.seen, halted.signed], [[], []]);
      await setSpendingHalt({ enabled: false, reason: "test", updatedBy: "test" });
      const poor = wallFor([a]);
      const s2 = await run(poor, { getPayerUsdcBalance: async () => 9_999n });
      assert.equal(s2.payerUnfunded, 1);
      assert.deepEqual(poor.signed, []);
      assert.equal(await count(), 1);
    });

    await t.test("money for approved requests that are not bought yet is kept back from regular purchases", async () => {
      process.env.OBSERVATORY_SELLER_RETEST_ENABLED = "true"; // 本番は既定で入っている
      const today = new Date().toISOString().slice(0, 10);
      const req = (id: string, o: Record<string, unknown> = {}) => ({
        id, requestedOn: today, sellerDomain: "asked.example", url: `https://asked.example/${id}`, method: "GET" as const,
        network: BASE, payTo: pay(70), expiresOn: today, amountUnits: "16000", ...o,
      });
      const pending = [req("reserve-a"), req("reserve-b")];
      const a = L("regular", 1);
      const buy = async (balance: bigint, sellerRetestCatalog: unknown) => {
        await seed([a]);
        await past(a, { daysAgo: 26 });
        const w = wallFor([a]);
        const s = await run(w, { getPayerUsdcBalance: async () => balance, sellerRetestCatalog });
        return [w.signed.length, s.payerUnfunded];
      };
      assert.deepEqual(await buy(41_999n, pending), [0, 1], "one unit short of 0.032 kept back plus 0.01");
      assert.deepEqual(await buy(42_000n, pending), [1, 0]);
      assert.deepEqual(await buy(10_000n, []), [1, 0], "nothing is kept back without a request");
      assert.deepEqual(await buy(10_000n, [req("reserve-old", { expiresOn: "2026-01-01" })]), [1, 0], "an expired request keeps nothing");
      assert.deepEqual(await buy(10_000n, [req("reserve-celo", { network: "eip155:42220" })]), [1, 0], "another chain's request keeps nothing on Base");

      // 買い終わった依頼の分は戻る。
      await seed([a]);
      await past(a, { daysAgo: 26 });
      await past(a, { daysAgo: 26 });
      await db.execute(sql`UPDATE x402_l1_purchases SET raw_response_meta = '{"sellerRequestId":"reserve-a"}'::jsonb, auth_nonce = '0xdone' WHERE id = (SELECT id FROM x402_l1_purchases LIMIT 1)`);
      const w = wallFor([a]);
      await run(w, { getPayerUsdcBalance: async () => 26_000n, sellerRetestCatalog: pending });
      assert.equal(w.signed.length, 1, "0.016 is kept back for the one left");
    });

    await t.test("the daily run is unchanged by the coverage limits", async () => {
      const a = L("daily", 1);
      await seed([a]);
      const w = wallFor([a]);
      const s = await runL1Batch({ getPayerUsdcBalance: FUNDED, fetchImpl: w.fetchImpl, batchBudgetMs: 200_000 });
      assert.equal(s.coverage, undefined);
      assert.ok(s.primaryFetchMs !== null);
    });

    await t.test("a failed read buys nothing and is told apart from an empty one", async () => {
      const a = L("readfail", 1, { payers: 9 });
      await seed([a]);
      await past(a, { daysAgo: 26 });
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      await db.execute(sql`ALTER TABLE host_lookup_daily RENAME TO host_lookup_daily_away`);
      try {
        const w = wallFor([a]);
        const s = await run(w);
        assert.equal(s.coverage?.readFailed, true);
        assert.deepEqual(w.signed, []);
      } finally {
        await db.execute(sql`ALTER TABLE host_lookup_daily_away RENAME TO host_lookup_daily`);
      }
    });

    await t.test("asked hosts stop at $0.50 a day, over several runs", async () => {
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      const all = Array.from({ length: 14 }, (_, i) => L(`askcap${i}`, i, { amount: "50000" }));
      await seed(all);
      for (const l of all) await asked(l, [0, 1]);
      const w = wallFor(all);
      const s = await run(w);
      assert.equal(s.coverage?.candidates.asked, 10);
      assert.equal(w.signed.length, 10);
      const again = wallFor(all);
      await run(again);
      assert.equal(again.signed.length, 0);
    });

    await t.test("one registered domain stops at $0.25 across pay_to addresses", async () => {
      const all = Array.from({ length: 7 }, (_, i) => ({ ...L("domusd", 1 + i, { amount: "50000" }), url: `https://h${i}.coverage-domusd.example/x` }));
      await seed(all);
      for (const l of all) await past(l, { daysAgo: 26 });
      const w = wallFor(all);
      await run(w);
      assert.equal(w.signed.length, 5);
    });

    await t.test("a reservation that throws ends the lane for this run", async () => {
      const all = [L("throw1", 1, { payers: 9 }), L("throw2", 2, { payers: 5 })];
      await seed(all);
      for (const l of all) await past(l, { daysAgo: 26 });
      await db.execute(sql`CREATE OR REPLACE FUNCTION coverage_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'coverage test'; END $$ LANGUAGE plpgsql`);
      await db.execute(sql`CREATE TRIGGER coverage_test_fail BEFORE INSERT ON x402_l1_purchases FOR EACH ROW EXECUTE FUNCTION coverage_test_fail()`);
      const w = wallFor(all);
      try {
        await run(w);
      } finally {
        await db.execute(sql`DROP TRIGGER coverage_test_fail ON x402_l1_purchases`);
        await db.execute(sql`DROP FUNCTION coverage_test_fail()`);
      }
      assert.deepEqual(names(w.seen), ["throw1"]);
    });

    await t.test("a 402 without a Base accept is not paid on another chain", async () => {
      process.env.OBSERVATORY_ARBITRUM_L1_ENABLED = "true";
      process.env.ARBITRUM_RPC_URL = "http://127.0.0.1:9";
      const a = L("pin", 1);
      await seed([a]);
      await past(a, { daysAgo: 26 });
      const arb = { scheme: "exact", network: ARB, amount: a.amount, asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", payTo: a.payTo, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } };
      await db.execute(sql`UPDATE x402_endpoints SET raw_accepts = raw_accepts || ${JSON.stringify([arb])}::jsonb`);
      const paid: string[] = [];
      const fetchImpl = async (u: string, init?: RequestInit) => {
        const h = new Headers(init?.headers);
        if (h.get("PAYMENT-SIGNATURE") ?? h.get("X-PAYMENT")) { paid.push(u); return new Response("{}", { status: 200 }); }
        return new Response(JSON.stringify({ x402Version: 2, accepts: [arb] }), { status: 402, headers: { "content-type": "application/json" } });
      };
      await run({ fetchImpl, signed: paid, seen: [] });
      assert.deepEqual(paid, []);
    });

    await t.test("the public seller page does not name the lane", async () => {
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      const a = L("label", 1);
      await seed([a]);
      await asked(a, [0, 1]);
      const w = wallFor([a]);
      await run(w);
      assert.equal(w.signed.length, 1);
      const { readSellerDetail } = await import("@/lib/sellers/reader");
      const page = JSON.stringify(await readSellerDetail(db, new URL(a.url).hostname));
      assert.ok(page.includes(a.url));
      assert.doesNotMatch(page, /"selection":"coverage"|coverageGroup/);
    });

    await t.test("a coverage purchase uses the public wallet and is published at once", async () => {
      const a = L("public", 1);
      await seed([a]);
      await past(a, { daysAgo: 26 });
      process.env.BLIND_PURCHASES_ENABLED = "true";
      process.env.HIDDEN_SAMPLE_SHARE = "1";
      process.env.OBSERVATORY_BLIND_WALLET_PRIVATE_KEY = `0x${"22".repeat(32)}`;
      await run(wallFor([a]));
      const r = rows(await db.execute(sql`SELECT blind_until FROM x402_l1_purchases WHERE attempted_at > now() - interval '1 hour'`));
      assert.equal(r.length, 1);
      assert.equal(r[0].blind_until, null);
    });

    await t.test("three runs at once without the lease stay inside the day limits and buy no listing twice", async () => {
      const all = Array.from({ length: 12 }, (_, i) => L(`race${i}`, 1 + i));
      for (const [n, usd, want] of [["5", "1.00", 5], ["120", "0.04", 4]] as const) {
        await seed(all);
        for (const l of all) await past(l, { daysAgo: 26 });
        process.env.L1_COVERAGE_MAX_PER_DAY = n;
        process.env.L1_COVERAGE_MAX_USD_PER_DAY = usd;
        const ws = [wallFor(all), wallFor(all), wallFor(all)];
        await Promise.all(ws.map((w) => run(w)));
        const signed = ws.flatMap((w) => w.signed);
        assert.equal(new Set(signed).size, signed.length, "no listing twice");
        assert.ok(signed.length >= 1 && signed.length <= want, `${signed.length} of ${want}`);
      }
    });

    await t.test("the reservation itself refuses past each day row, and a refusal leaves no count behind", async () => {
      process.env.L1_COVERAGE_ASKED_HOSTS = "on";
      const due = L("rowdue", 1), ask = L("rowask", 2), pop = L("rowpop", 3, { payers: 9 });
      const cases = [["coverage", 1_000_000, []], ["coverage_count", 120, []], ["coverage_first", 20, ["rowdue"]], ["coverage_asked", 500_000, ["rowdue", "rowpop"]]] as const;
      for (const [pool, full, want] of cases) {
        await seed([due, ask, pop]);
        await past(due, { daysAgo: 26 });
        await asked(ask, [0, 1]);
        await db.execute(sql`INSERT INTO x402_l1_spend_pool_daily (day, pool, spent_units) VALUES ((now() AT TIME ZONE 'utc')::date, ${pool}, ${String(full)})`);
        const w = wallFor([due, ask, pop]);
        await run(w);
        assert.deepEqual(names(w.signed), [...want], pool);
        const left = rows(await db.execute(sql`SELECT pool, spent_units::text AS n FROM x402_l1_spend_pool_daily`));
        assert.equal(left.filter((r) => String(r.pool).startsWith("coverage:")).length, want.length, `${pool}: listing rows`);
        assert.equal(Number(left.find((r) => r.pool === pool)?.n), full, `${pool}: unchanged`);
        assert.equal(Number(left.find((r) => r.pool === "unproven")?.n ?? 0), want.length * 10_000, `${pool}: shared row`);
      }
    });

    await t.test("listings never bought before stop at 20 a day while rebuys go on", async () => {
      const fresh = Array.from({ length: 24 }, (_, i) => L(`new${i}`, 1 + i, { amount: "1000", payers: 9 }));
      const due = Array.from({ length: 4 }, (_, i) => L(`re${i}`, 60 + i, { amount: "1000" }));
      await seed([...fresh, ...due]);
      for (const l of due.slice(0, 2)) await past(l, { daysAgo: 26 });
      const w = wallFor([...fresh, ...due]);
      await run(w);
      assert.equal(names(w.signed).filter((x) => x.startsWith("new")).length, 20);
      for (const l of due.slice(2)) await past(l, { daysAgo: 26 });
      const w2 = wallFor([...fresh, ...due]);
      await run(w2);
      assert.deepEqual(names(w2.signed).sort(), ["re2", "re3"]);
    });
  });
}
