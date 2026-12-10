// 配布物ごとの「鍵なし → 鍵つき → 初めて使われた鍵 → 有料」の UTC 週の表（2026-12-07）を、本物のルートと DB で確かめる。
// WORK_ORDERS の完了条件の表の行をここで再現する:
//   鍵つき UA elizaos-plugin-vet402-check/0.1.2 の /check → その client の鍵つき +1
//   鍵なしの同じ呼び出し → 鍵なし +1、鍵つきは増えない
//   新しい鍵の最初の呼び出し → 初めて使われた鍵 +1（その client）
//   vet402-surface-consistency-canary の鍵つき → 表のどの client にも入らない
//   3 つの表の列に UA の生の文字列・IP・鍵の値が無い
//   少人数を伏せる（/stats と同じ 3 人）: 鍵の持ち主 1・2 の client は鍵つき・初めての鍵が null、3 人で出る。
//   同じ user_id の鍵 2 本は 1 人、owner_relation=self の鍵は数えない。有料は件数 1・2 と財布 3 未満で伏せる。
// あわせて: 表が無い DB では週の口が 503 not_applied、鍵つきの /check は 200 のまま。
//
// Run: TEST_DATABASE_URL=postgres:///vouch_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/client-usage-weekly.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const ELIZA_UA = "elizaos-plugin-vet402-check/0.1.2";
const CANARY_UA = "vet402-surface-consistency-canary/1.0";

if (!TEST_DB) {
  test("client usage weekly (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("weekly per-client funnel: keyless, keyed, first-used keys and paid, self-monitor left out", async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { GET: checkGET } = await import("@/app/api/v1/check/route");
    const { GET: resolveGET } = await import("@/app/api/v1/resolve/route");
    const { GET: resourceDecisionGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { GET: weeklyGET } = await import("@/app/api/v1/usage/weekly/route");
    const { upsertPaidClientUsage } = await import("@/lib/api/client-usage-keyed");
    const { utcWeekStart } = await import("@/lib/api/keyless-week");
    const { NextRequest } = await import("next/server");
    const { sql } = await import("drizzle-orm");

    const db = getDb()!;
    const rows = (raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[])];
    const psqlFile = (file: string) =>
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], { stdio: "pipe" });
    for (const file of [
      "2026-10-26-decision-usage-chain.sql",
      "2026-11-26-client-usage-daily-network.sql",
      "2026-11-30-paid-check.sql",
      "2026-12-01-keyless-daily-usage.sql",
    ]) {
      psqlFile(file);
    }
    await db.execute(sql`DROP TABLE IF EXISTS client_usage_keyed_daily, api_key_entry, client_usage_paid_daily`);

    const pending: Array<() => Promise<void>> = [];
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    const prevDaily = process.env.KEYLESS_DAILY_X402;
    const prevPepper = process.env.API_KEY_PEPPER;
    delete process.env.KEYLESS_DAILY_X402;
    process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "client-usage-weekly-pepper";
    process.env.PROXY_HEADER_SOURCE = "generic";
    t.after(() => {
      setAfterResponseSchedulerForTest(null);
      decisionCache.clear();
      if (prevDaily === undefined) delete process.env.KEYLESS_DAILY_X402;
      else process.env.KEYLESS_DAILY_X402 = prevDaily;
      if (prevPepper === undefined) delete process.env.API_KEY_PEPPER;
      else process.env.API_KEY_PEPPER = prevPepper;
    });
    const drain = async () => {
      while (pending.length) await pending.shift()!();
    };

    const CELO_URL = "https://keyed-check-celo.example/api";
    const BASE_ACCEPT = {
      amount: "1000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      network: "eip155:8453",
      payTo: "0x" + "22".repeat(20),
    };
    const CELO_ACCEPT = { amount: "1000", asset: "0x" + "ce".repeat(20), network: "eip155:42220", payTo: "0x" + "11".repeat(20) };
    const accepts = [BASE_ACCEPT, CELO_ACCEPT];
    await db.execute(sql`TRUNCATE client_usage_daily, client_usage_daily_network, decision_usage_daily, decision_usage_monthly_published, ip_rate_limits, x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_resource_aliases`);
    await syncCatalog({
      fetchResult: {
        items: [parseCatalogItem({ resource: CELO_URL, accepts, extensions: { bazaar: { info: { input: { method: "GET" } } } } })],
        totalCount: 1,
        fetchedCount: 1,
        complete: true,
      },
      today: "2026-12-03",
    });
    const listed = rows(await db.execute(sql`SELECT id::text AS id, resource_id, canonical_url, network FROM x402_endpoints WHERE resource_url = ${CELO_URL}`));
    const celo = listed[0];
    assert.ok(celo, "celo listing was synced");
    assert.equal(String(celo.network), "eip155:8453", "catalog primary accept is Base (production-like)");
    const url = String(celo.canonical_url);
    const obs = String(celo.id);
    const resourceId = String(celo.resource_id);
    const scoredAt = "2026-12-03T00:00:00.000Z";
    const result = {
      recommendation: "ALLOW",
      reason_codes: ["l0_pass"],
      reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
      evidence: [],
      rules_version: "test",
      degraded: false,
      evidence_age: null,
      scoredAt,
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      verified_terms: {
        purchase_id: "celo-p1",
        pay_to: CELO_ACCEPT.payTo,
        asset: CELO_ACCEPT.asset,
        amount: CELO_ACCEPT.amount,
        decimals: 6,
        network: "eip155:42220",
        scheme: "exact",
        protocol: "x402",
        verified_at: scoredAt,
      },
      verified_pay_to_by_network: [{ network: "eip155:42220", pay_to: CELO_ACCEPT.payTo, purchase_id: "celo-p1", verified_at: scoredAt }],
      refunds: null,
      alternatives: [],
    };
    for (const halt of [0, 1]) {
      decisionCache.set(`${obs}|payer|-|0|0|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
      decisionCache.set(`${obs}|payer|-|0|0|noscore|${halt}`, { result: result as never, expiresAt: Date.now() + 60_000 });
    }


    let ipSeq = 20;
    const nextIp = () => `198.51.100.${++ipSeq}`;
    const call = async (ua: string, auth?: string) => {
      const headers: Record<string, string> = { "x-forwarded-for": nextIp(), "user-agent": ua };
      if (auth) headers.authorization = `Bearer ${auth}`;
      const res = await checkGET(new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(url)}`, { headers }));
      const body = await res.json().catch(() => null);
      await drain();
      return { status: res.status, body };
    };
    const weekly = async () => {
      const res = await weeklyGET(new NextRequest("http://localhost/api/v1/usage/weekly", { headers: { "x-forwarded-for": nextIp() } }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    type Row = {
      client: string;
      keyless_calls: number;
      keyed_calls: number | null;
      new_keys: number | null;
      keyed_withheld: boolean;
      paid_calls: number | null;
      paid_amount_atomic: string | null;
      paid_withheld: boolean;
    };
    const withheldKeyed = { keyed_calls: null, new_keys: null, keyed_withheld: true };
    const rowOf = (body: Record<string, unknown>, client: string): Row | undefined =>
      (body.clients as Row[]).find((r) => r.client === client);
    // touchApiKeyUsage は投げっぱなし（void）なので、first_used_at が入るまで待つ。
    const waitFirstUsed = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const r = rows(await db.execute(sql`SELECT first_used_at FROM api_keys WHERE id = ${id}::uuid`))[0];
        if (r?.first_used_at) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail("first_used_at was not set");
    };

    // 0. 表が無い: 週の口は 503 not_applied、鍵つきの /check は 200 のまま（書き込みの失敗は捨てる）。
    const preKey = await createApiKey({ name: "weekly-pre" });
    const pre = await call(ELIZA_UA, preKey.key);
    assert.equal(pre.status, 200, JSON.stringify(pre.body).slice(0, 300));
    const notApplied = await weekly();
    assert.equal(notApplied.status, 503);
    assert.equal(notApplied.body.error, "not_applied");
    assert.deepEqual(notApplied.body.missing, ["client_usage_keyed_daily", "api_key_entry", "client_usage_paid_daily"]);

    psqlFile("2026-12-07-client-usage-keyed-paid.sql");
    psqlFile("2026-12-07-client-usage-keyed-paid.sql"); // 2 回目も通る
    await db.execute(sql`DELETE FROM api_keys WHERE first_used_at IS NOT NULL`);
    await db.execute(sql`TRUNCATE client_usage_daily`);

    const empty = await weekly();
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.equal(empty.body.week_start, utcWeekStart());
    assert.deepEqual(empty.body.clients, []);
    assert.equal(empty.body.keyless_daily_limit_calls, 0);

    // 1. 新しい鍵・鍵つき・名乗る統合 → 鍵つき +1、初めて使われた鍵 +1。ただし持ち主 1 人なので公開は伏せる
    const key = await createApiKey({ name: "weekly-eliza" });
    const keyed = await call(ELIZA_UA, key.key);
    assert.equal(keyed.status, 200, JSON.stringify(keyed.body).slice(0, 300));
    await waitFirstUsed(key.id);
    let w = await weekly();
    assert.deepEqual(rowOf(w.body, ELIZA_UA), {
      client: ELIZA_UA, keyless_calls: 0, ...withheldKeyed, paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false,
    });
    assert.equal((w.body.totals as Row).keyed_calls, null, "1 人の分は合計からも戻せない");
    assert.equal((w.body.withheld_combined as Row).keyed_calls, null);
    assert.equal((w.body.withholding as { min_key_owners: number }).min_key_owners, 3);
    // 伏せた下の数は日次の表には入っている（内部の読み取りでは数えられる）
    const keyedRaw = rows(await db.execute(sql`SELECT sum(count)::int AS n FROM client_usage_keyed_daily WHERE client = ${ELIZA_UA}`))[0];
    assert.equal(keyedRaw?.n, 1);

    // 2. 鍵なしの同じ呼び出し → 鍵なし +1（鍵なしは伏せない）、鍵つきは伏せたまま
    const keyless = await call(ELIZA_UA);
    assert.equal(keyless.status, 200);
    w = await weekly();
    assert.deepEqual(rowOf(w.body, ELIZA_UA), {
      client: ELIZA_UA, keyless_calls: 1, ...withheldKeyed, paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false,
    });
    assert.equal((w.body.totals as Row).keyless_calls, 1);

    // 同じ鍵の 2 回目も持ち主は 1 人のまま
    await call(ELIZA_UA, key.key);
    // 2 人目は同じ user_id の鍵 2 本（1 人と数える）。self の鍵は数えない。
    const ownerB = "0b0b0b0b-0000-4000-8000-00000000000b";
    const keyB1 = await createApiKey({ name: "weekly-b1", userId: ownerB });
    const keyB2 = await createApiKey({ name: "weekly-b2", userId: ownerB });
    const keySelf = await createApiKey({ name: "weekly-self" });
    await db.execute(sql`UPDATE api_keys SET owner_relation = 'self' WHERE id = ${keySelf.id}::uuid`);
    for (const k of [keyB1, keyB2, keySelf]) {
      assert.equal((await call(ELIZA_UA, k.key)).status, 200);
      await waitFirstUsed(k.id);
    }
    w = await weekly();
    assert.deepEqual(
      { ...rowOf(w.body, ELIZA_UA) },
      { client: ELIZA_UA, keyless_calls: 1, ...withheldKeyed, paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false },
      "2 owners (key, ownerB) stay withheld",
    );

    // 3 人目で出る: 鍵つき 2 + 1 + 1 + 1 = 5、初めての鍵 4（self の鍵も件数には入る。持ち主の数には入らない）
    const keyC = await createApiKey({ name: "weekly-c" });
    assert.equal((await call(ELIZA_UA, keyC.key)).status, 200);
    await waitFirstUsed(keyC.id);
    w = await weekly();
    assert.deepEqual(rowOf(w.body, ELIZA_UA), {
      client: ELIZA_UA, keyless_calls: 1, keyed_calls: 6, new_keys: 5, keyed_withheld: false,
      paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false,
    });
    assert.equal(rowOf(w.body, ELIZA_UA)?.keyed_calls, 6);

    // 3. 自社のカナリアの鍵つき（新しい鍵）→ どの client にも入らない
    const canaryKey = await createApiKey({ name: "weekly-canary" });
    const canary = await call(CANARY_UA, canaryKey.key);
    assert.equal(canary.status, 200);
    await waitFirstUsed(canaryKey.id);
    w = await weekly();
    assert.equal(rowOf(w.body, "self-monitor"), undefined);
    assert.deepEqual(
      (w.body.clients as Row[]).map((r) => r.client),
      [ELIZA_UA],
      "canary adds no client row",
    );
    assert.deepEqual(w.body.totals, {
      keyless_calls: 1, keyed_calls: 6, new_keys: 5, keyed_withheld: false,
      paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false,
    });

    // 4. resolve と resources の decision の鍵つきも同じ client に足す
    const resolveRes = await resolveGET(
      new NextRequest(`http://localhost/api/v1/resolve?q=${encodeURIComponent(url)}`, {
        headers: { "x-forwarded-for": nextIp(), "user-agent": ELIZA_UA, authorization: `Bearer ${key.key}` },
      }),
    );
    assert.equal(resolveRes.status, 200);
    await drain();
    const resourceRes = await resourceDecisionGET(
      new NextRequest(`http://localhost/api/v1/resources/${resourceId}/decision?role=payer`, {
        headers: { "x-forwarded-for": nextIp(), "user-agent": ELIZA_UA, authorization: `Bearer ${key.key}` },
      }),
      { params: Promise.resolve({ resourceId }) },
    );
    assert.equal(resourceRes.status, 200);
    await drain();
    const byRoute = rows(
      await db.execute(sql`SELECT route, count::int AS n FROM client_usage_keyed_daily WHERE client = ${ELIZA_UA} ORDER BY route`),
    );
    assert.deepEqual(byRoute, [
      { route: "decision", n: 1 },
      { route: "resolve", n: 1 },
      { route: "rest:check", n: 6 },
    ]);
    // 無効な鍵の resolve は数えない
    await resolveGET(
      new NextRequest(`http://localhost/api/v1/resolve?q=${encodeURIComponent(url)}`, {
        headers: { "x-forwarded-for": nextIp(), "user-agent": ELIZA_UA, authorization: "Bearer vouch_live_not_a_real_key" },
      }),
    );
    await drain();
    w = await weekly();
    assert.equal(rowOf(w.body, ELIZA_UA)?.keyed_calls, 8);

    // 5. 有料: 日次の表から週に出る（決済の経路は通さない。記帳の関数を直接）
    await upsertPaidClientUsage(ELIZA_UA, "paid:check", "x402", "2000");
    await upsertPaidClientUsage(ELIZA_UA, "paid:check", "x402", "2000");
    await upsertPaidClientUsage("self-monitor", "paid:check", "mpp", "2000");
    w = await weekly();
    // 2 件は伏せる。合計・帳簿からも戻せない
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_calls, null);
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_amount_atomic, null);
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_withheld, true);
    assert.equal((w.body.totals as Row).paid_calls, null);
    assert.ok(w.body.paid_ledger && typeof w.body.paid_ledger === "object");
    // 3 件目でも、帳簿の自社以外の財布が 3 未満の週は伏せる
    await upsertPaidClientUsage(ELIZA_UA, "paid:check", "x402", "2000");
    const pay = (payer: string, tx: string, own = false) =>
      db.execute(sql`INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
                     VALUES ('eip155:8453', 'x402', ${payer}, '2000', ${tx}, 'paid:check', ${own})`);
    await db.execute(sql`TRUNCATE x402_overage_payments`);
    await pay("0x" + "a1".repeat(20), "0xt1");
    await pay("0x" + "A1".repeat(20), "0xt2"); // 大文字小文字違いは同じ財布
    await pay("0x" + "b2".repeat(20), "0xt3");
    await pay("0x" + "c3".repeat(20), "0xt4", true); // 自社の財布は数えない
    w = await weekly();
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_calls, null, "2 wallets: withheld");
    assert.deepEqual(w.body.paid_ledger, { calls: null, own_wallet_calls: 1, amount_atomic: null, withheld: true });
    await pay("0x" + "d4".repeat(20), "0xt5");
    w = await weekly();
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_calls, 3);
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_amount_atomic, "6000");
    assert.equal(rowOf(w.body, ELIZA_UA)?.paid_withheld, false);
    assert.deepEqual(w.body.paid_ledger, { calls: 5, own_wallet_calls: 1, amount_atomic: "10000", withheld: false });

    // 6. 列: UA の生の文字列・IP・鍵の値が無い。保存された値にも生の UA・鍵が無い
    const cols = rows(
      await db.execute(sql`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name IN ('client_usage_keyed_daily', 'api_key_entry', 'client_usage_paid_daily')
        ORDER BY table_name, ordinal_position
      `),
    ).map((r) => `${r.table_name}.${r.column_name}`);
    assert.deepEqual(cols, [
      "api_key_entry.api_key_id",
      "api_key_entry.client",
      "api_key_entry.route",
      "api_key_entry.first_day",
      "client_usage_keyed_daily.day",
      "client_usage_keyed_daily.client",
      "client_usage_keyed_daily.route",
      "client_usage_keyed_daily.count",
      "client_usage_paid_daily.day",
      "client_usage_paid_daily.client",
      "client_usage_paid_daily.route",
      "client_usage_paid_daily.rail",
      "client_usage_paid_daily.count",
      "client_usage_paid_daily.amount_atomic",
    ]);
    const dump = JSON.stringify(
      rows(await db.execute(sql`SELECT row_to_json(e)::text AS j FROM api_key_entry e UNION ALL SELECT row_to_json(k)::text FROM client_usage_keyed_daily k`)),
    );
    assert.doesNotMatch(dump, new RegExp(key.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(dump, /198\.51\.100\.|canary\/1\.0/);
    // 週の応答に鍵の id・持ち主が無い
    assert.doesNotMatch(JSON.stringify(w.body), new RegExp(`${key.id}|${canaryKey.id}|${keyC.id}|${ownerB}`));
  });
}
