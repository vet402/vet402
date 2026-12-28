// 2026-12-28: 鍵なしの日の無料枠を 2 つに分け、check と decision の口だけ 1,000 回にした。有効な鍵の decision にも、鍵ごとに
// 1 日 1,000 回を月の枠の前に付けた。境目・独立・同時・鍵と月の枠・UTC の日替わり・表が読めない時を、本物の口と DB で確かめる。
// 上限の後に「鍵を作ったか・払ったか」の 2 つの計数も、402 の本文から記録までを通す。CDP の facilitator は差し替える（外へ出ない）。
// Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/keyless-1000-1228.pg.test.ts
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { keylessVerdictDeps, WITH_VERDICT_URL } from "./helpers/keyless-verdict-deps";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless 1000 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyless-1000-pepper";
  process.env.KEYLESS_DAILY_X402 = "1";
  const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  const NO_VERDICT_URL = "https://nobody-here.example/x";
  const tasks: Array<() => Promise<void>> = [];
  const drain = async () => {
    for (const t of tasks.splice(0)) await t();
  };
  const rowsOf = <T,>(r: unknown): T[] => [...((r as { rows?: T[] }).rows ?? (r as T[]))].map((x) => ({ ...x }));

  async function env() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  }
  async function one<T>(q: (sql: Awaited<ReturnType<typeof env>>["sql"]) => unknown): Promise<T | undefined> {
    const { db, sql } = await env();
    return rowsOf<T>(await db.execute(q(sql) as never))[0];
  }

  beforeEach(async () => {
    const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    setMcpDepsForTest(keylessVerdictDeps());
    __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    tasks.length = 0;
    setAfterResponseSchedulerForTest((t) => tasks.push(t));
    const { db, sql } = await env();
    await db.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits, client_usage_daily`);
  });
  afterEach(async () => {
    mock.timers.reset();
    mock.restoreAll();
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    setAfterResponseSchedulerForTest(null);
  });

  const at = (ip: string, h: Record<string, string> = {}) => ({ headers: { "x-real-ip": ip, ...h } });
  const check = async (ip: string, h: Record<string, string> = {}, url = WITH_VERDICT_URL) =>
    (await import("@/app/api/v1/check/route")).GET(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}`, at(ip, h)));
  const decision = async (ip: string, h: Record<string, string> = {}, url = WITH_VERDICT_URL) =>
    (await import("@/app/api/v1/decision/route")).GET(new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(url)}`, at(ip, h)));
  const resourceDecision = async (ip: string, h: Record<string, string>, id: string) =>
    (await import("@/app/api/v1/resources/[resourceId]/decision/route")).GET(
      new NextRequest(`https://vet402.com/api/v1/resources/${id}/decision`, at(ip, h)),
      { params: Promise.resolve({ resourceId: id }) },
    );
  const page = async (ip: string) =>
    (await import("@/lib/keyless-daily/gate")).keylessDailyCheckPageGate(new Request("http://internal", at(ip)));
  const tool = async (ip: string) =>
    (await import("@/lib/keyless-daily/gate")).keylessDailyMcpGate(new Request("http://internal", at(ip)), "check_my_x402_endpoint");

  async function setCount(rowId: string, n: number, day?: string) {
    const { utcDay } = await import("@/lib/api/keyless-week");
    const { db, sql } = await env();
    await db.execute(sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${rowId}, ${day ?? utcDay()}::date, ${n})
      ON CONFLICT (ip_hash, day) DO UPDATE SET count = ${n}`);
  }
  async function ipRow(ip: string, pool: "check" | "mcp") {
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { keylessDailyRowId } = await import("@/lib/keyless-daily/usage");
    return keylessDailyRowId((await keylessDailyIpHash(ip))!, pool);
  }
  const keyRows = async () => {
    const { db, sql } = await env();
    return rowsOf<{ day: string; n: number }>(
      await db.execute(sql`SELECT day::text AS day, count::int AS n FROM keyless_daily_usage WHERE ip_hash LIKE 'key:%' ORDER BY day, count`),
    );
  };
  async function newKey(plan = "free") {
    const { createAccountWithApiKey } = await import("@/lib/db/accounts");
    const { db, sql } = await env();
    const created = await createAccountWithApiKey({ email: `k1000-${randomUUID()}@example.com`, keyName: "keyless-1000" });
    if (plan !== "free") {
      await db.execute(sql`UPDATE api_keys SET plan = ${plan} WHERE id = ${created.apiKey.id}::uuid`);
      await db.execute(sql`UPDATE accounts SET plan = ${plan} WHERE id = (SELECT user_id FROM api_keys WHERE id = ${created.apiKey.id}::uuid)`);
    }
    return { id: created.apiKey.id, auth: { authorization: `Bearer ${created.apiKey.key}` } };
  }
  /** 鍵の行を n 回使った所にする（1 回呼んで行を作り、数を書き換える）。 */
  async function burnKey(n: number) {
    const { db, sql } = await env();
    await db.execute(sql`UPDATE keyless_daily_usage SET count = ${n} WHERE ip_hash LIKE 'key:%'`);
  }
  const quota = async (keyId: string) =>
    Number((await one<{ n: number }>((sql) => sql`SELECT coalesce(sum(o.count), 0)::int AS n FROM owner_usage o JOIN api_keys k ON o.user_id = coalesce(k.user_id, k.id) WHERE k.id = ${keyId}::uuid`))?.n);
  const calls = async (keyId: string) =>
    Number((await one<{ n: number }>((sql) => sql`SELECT coalesce(sum(count), 0)::int AS n FROM api_usage WHERE api_key_id = ${keyId}::uuid`))?.n);
  const setQuota = async (keyId: string, n: number) => {
    const { currentUsagePeriod } = await import("@/lib/api/rate-limit");
    const { db, sql } = await env();
    await db.execute(sql`INSERT INTO owner_usage (user_id, period, count) SELECT coalesce(user_id, id), ${currentUsagePeriod()}, ${n} FROM api_keys WHERE id = ${keyId}::uuid
      ON CONFLICT (user_id, period) DO UPDATE SET count = ${n}`);
  };
  const usageRows = async (client: string) => {
    const { db, sql } = await env();
    return rowsOf<{ route: string; n: number }>(await db.execute(sql`SELECT route, count::int AS n FROM client_usage_daily WHERE client = ${client} ORDER BY route`));
  };

  test("鍵なし: 1,000 回目は無料、1,001 回目は 402（check と decision は同じ枠）", async () => {
    const ip = "203.0.113.10";
    await setCount(await ipRow(ip, "check"), 998);
    assert.equal((await check(ip)).status, 200, "999th");
    assert.equal((await decision(ip)).status, 200, "1,000th");
    for (const res of [await check(ip), await decision(ip)]) {
      assert.equal(res.status, 402, "1,001st");
      const body = await res.json();
      assert.equal(body.limit, 1000);
      assert.equal(body.accepts[0].amount, "2000");
      assert.match(body.message, /limited to 1,000 per UTC day/);
    }
  });

  test("/check のページと MCP の道具: 100 回目は通り、101 回目は止まる（同じ枠）", async () => {
    const ip = "203.0.113.11";
    await setCount(await ipRow(ip, "mcp"), 98);
    assert.equal((await page(ip)).kind, "allowed", "99th");
    assert.equal(await tool(ip), null, "100th");
    const over = await page(ip);
    assert.equal(over.kind === "exceeded" && over.fields.limit, 100);
    assert.equal(JSON.parse((await tool(ip))!.content[0]!.text).limit, 100);
  });

  test("2 つの枠は独立: 片方を使い切っても他方は初めから数える", async () => {
    const a = "203.0.113.12";
    await setCount(await ipRow(a, "check"), 1000);
    assert.equal((await check(a)).status, 402);
    assert.equal((await page(a)).kind, "allowed");
    assert.equal(await tool(a), null);
    const b = "203.0.113.13";
    await setCount(await ipRow(b, "mcp"), 100);
    assert.equal((await page(b)).kind, "exceeded");
    assert.equal((await check(b)).status, 200);
    assert.equal((await decision(b)).status, 200);
    const { readKeylessDailyCount } = await import("@/lib/keyless-daily/usage");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const read = async (ip: string) => [await readKeylessDailyCount((await keylessDailyIpHash(ip))!, "check"), await readKeylessDailyCount((await keylessDailyIpHash(ip))!, "mcp")];
    assert.deepEqual(await read(a), [1000, 2]);
    assert.deepEqual(await read(b), [2, 100]);
  });

  test("同時の 30 回が境目をまたいでも、鍵なしも鍵も 1,000 回を超えない", async () => {
    const { tryConsumeKeylessDailyFreeSlot, tryConsumeKeyedDailyFreeSlot } = await import("@/lib/keyless-daily/usage");
    await setCount("check:concurrent", 990);
    const slots = await Promise.all(Array.from({ length: 30 }, () => tryConsumeKeylessDailyFreeSlot("concurrent", "check")));
    assert.equal(slots.filter((s) => s === "allowed").length, 10);
    assert.equal(slots.filter((s) => s === "exceeded").length, 20);
    const id = randomUUID();
    assert.ok(await tryConsumeKeyedDailyFreeSlot(id));
    await burnKey(990);
    const keyed = await Promise.all(Array.from({ length: 30 }, () => tryConsumeKeyedDailyFreeSlot(id)));
    assert.equal(keyed.filter((s) => s !== null).length, 10);
    assert.deepEqual((await keyRows()).map((r) => r.n), [1000]);
  });

  for (const plan of ["free", "pro"]) {
    test(`鍵（${plan}）: 1,000 回目まで月の枠は動かず、1,001 回目から月の枠を 1 ずつ使う。回数の集計は全部数える`, async () => {
      const key = await newKey(plan);
      const ip = "203.0.113.14";
      await setCount(await ipRow(ip, "check"), 1000);
      const first = await decision(ip, key.auth);
      assert.equal(first.status, 200, "a key is outside the IP count");
      assert.equal(first.headers.get("X-RateLimit-Used"), "0");
      await burnKey(999);
      assert.equal((await decision(ip, key.auth)).status, 200, "1,000th");
      assert.equal(await quota(key.id), 0);
      const past = await decision(ip, key.auth);
      assert.equal(past.status, 200, "1,001st");
      assert.equal(past.headers.get("X-RateLimit-Used"), "1");
      assert.equal(await quota(key.id), 1);
      assert.equal(await calls(key.id), 3, "api_usage counts free and quota calls alike");
      assert.deepEqual((await keyRows()).map((r) => r.n), [1000]);
    });
  }

  test("鍵: 枠は鍵ごと。月の枠が空でも 1 日の枠があれば答え、両方空なら 429", async () => {
    const a = await newKey();
    const b = await newKey();
    const ip = "203.0.113.15";
    await setQuota(a.id, 3000);
    assert.equal((await decision(ip, a.auth)).status, 200);
    await burnKey(1000);
    const over = await decision(ip, a.auth);
    assert.equal(over.status, 429);
    assert.equal((await over.json()).error, "rate_limit_exceeded");
    assert.equal((await decision(ip, b.auth)).status, 200, "another key has its own count");
    assert.deepEqual((await keyRows()).map((r) => r.n), [1, 1000]);
  });

  test("鍵: 判定の無い答えと 404 は 1 日の枠を戻し、月の枠には触らない。/check は鍵つきでも数えない", async () => {
    const key = await newKey();
    const ip = "203.0.113.16";
    assert.equal((await decision(ip, key.auth)).status, 200);
    assert.equal((await decision(ip, key.auth, NO_VERDICT_URL)).status, 200);
    assert.equal((await resourceDecision(ip, key.auth, "a".repeat(64))).status, 404);
    assert.equal((await check(ip, key.auth)).status, 200);
    for (let i = 0; i < 50 && ((await keyRows())[0]?.n !== 1 || (await calls(key.id)) !== 1); i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual((await keyRows()).map((r) => r.n), [1]);
    assert.equal(await calls(key.id), 1);
    assert.equal(await quota(key.id), 0);
  });

  test("UTC の日替わり: 使い切った IP も鍵も 00:00 UTC から新しい 1,000 回。前の日の 1 回は前の日へ戻る", async () => {
    const { refundKeyedDailyFreeSlot } = await import("@/lib/keyless-daily/usage");
    const key = await newKey();
    const ip = "203.0.113.17";
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const next = new Date().toISOString().slice(0, 10);
    mock.timers.enable({ apis: ["Date"], now: Date.parse(`${day}T23:59:59.000Z`) });
    await setCount(await ipRow(ip, "check"), 1000, day);
    assert.equal((await check(ip)).status, 402);
    assert.equal((await decision(ip, key.auth)).status, 200);
    await burnKey(1000);
    mock.timers.setTime(Date.parse(`${next}T00:00:00.000Z`));
    assert.equal((await check(ip)).status, 200);
    assert.equal((await decision(ip, key.auth)).status, 200);
    assert.equal(await quota(key.id), 0, "the new day has its own free calls");
    assert.deepEqual(await keyRows(), [{ day, n: 1000 }, { day: next, n: 1 }]);
    await refundKeyedDailyFreeSlot(key.id, day);
    assert.deepEqual(await keyRows(), [{ day, n: 999 }, { day: next, n: 1 }]);
  });

  for (const [name, broken, fixed] of [
    ["表が無い", "ALTER TABLE keyless_daily_usage RENAME TO keyless_daily_usage_hidden", "ALTER TABLE keyless_daily_usage_hidden RENAME TO keyless_daily_usage"],
    [
      "読み書きが落ちる",
      "CREATE OR REPLACE FUNCTION k1000_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$; CREATE TRIGGER k1000_boom BEFORE INSERT ON keyless_daily_usage FOR EACH ROW EXECUTE FUNCTION k1000_boom()",
      "DROP TRIGGER k1000_boom ON keyless_daily_usage; DROP FUNCTION k1000_boom()",
    ],
  ] as const) {
    test(`枠の表が読めない時（${name}）: 鍵なしは今までどおり答え、鍵は今までどおり月の枠を使う。500 にならない`, async () => {
      const key = await newKey();
      const { db, sql } = await env();
      await db.execute(sql.raw(broken));
      try {
        assert.equal((await check("203.0.113.18")).status, 200);
        assert.equal((await decision("203.0.113.18")).status, 200);
        assert.equal((await page("203.0.113.18")).kind, "off");
        assert.equal(await tool("203.0.113.18"), null);
        assert.equal((await decision("203.0.113.18", key.auth)).status, 200);
        assert.equal(await quota(key.id), 1);
      } finally {
        await db.execute(sql.raw(fixed));
      }
    });
  }

  test("旗が閉じている間は、鍵の 1 日の枠も無い（今までどおり月の枠）", async () => {
    const key = await newKey();
    process.env.KEYLESS_DAILY_X402 = "0";
    try {
      assert.equal((await decision("203.0.113.19", key.auth)).status, 200);
    } finally {
      process.env.KEYLESS_DAILY_X402 = "1";
    }
    assert.equal(await quota(key.id), 1);
    assert.deepEqual(await keyRows(), []);
  });

  test("計数 1: 402 の get_key_url の ref で /signup の口から鍵を作ると keyless_limit_ref_key が 1", async () => {
    const { signupLimitRefParam } = await import("@/lib/keyless-daily/limit-ref");
    const { POST } = await import("@/app/api/signup/route");
    const ip = "203.0.113.20";
    await setCount(await ipRow(ip, "check"), 1000);
    const url = new URL((await (await check(ip)).json()).get_key_url);
    const ref = signupLimitRefParam(url.searchParams.get("ref"));
    assert.ok(ref, "the sign-up page passes the ref on");
    const signup = () =>
      POST(
        new NextRequest("https://vet402.com/api/signup", {
          method: "POST",
          headers: { origin: "https://vet402.com", host: "vet402.com", "content-type": "application/json", "x-real-ip": ip },
          body: JSON.stringify({ email: `k1000-${randomUUID()}@example.com`, ref }),
        }),
      );
    assert.equal((await signup()).status, 201);
    await drain();
    assert.deepEqual(await usageRows("keyless_limit_ref_key"), [{ route: "rest:check", n: 1 }]);
    assert.equal((await signup()).status, 201);
    await drain();
    assert.deepEqual(await usageRows("keyless_limit_ref_key"), [{ route: "rest:check", n: 1 }], "one ref counts once");
  });

  async function paymentHeader(): Promise<string> {
    const { b64json, paymentRequirements, USDC } = await import("@/lib/x402/base-usdc");
    const { privateKeyToAccount } = await import("viem/accounts");
    const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const authz = {
      from: payer.address,
      to: BASE_PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: `0x${randomBytes(32).toString("hex")}` as `0x${string}`,
    };
    const field = (name: string, type: string) => ({ name, type });
    const signature = await payer.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
      types: {
        TransferWithAuthorization: [field("from", "address"), field("to", "address"), field("value", "uint256"), field("validAfter", "uint256"), field("validBefore", "uint256"), field("nonce", "bytes32")],
      },
      primaryType: "TransferWithAuthorization",
      message: { ...authz, value: 2000n, validAfter: BigInt(authz.validAfter), validBefore: BigInt(authz.validBefore) },
    });
    return b64json({ x402Version: 2, accepted: paymentRequirements({ amount: "2000", payTo: BASE_PAYTO }), payload: { signature, authorization: authz } });
  }

  test("計数 2: check の枠を使い切った日に払うと keyless_limit_paid_same_day が 1（2 回目は足さない・使い切っていなければ 0）", async () => {
    mock.method(globalThis, "fetch", async (url: string | URL | Request) =>
      String(url instanceof Request ? url.url : url).endsWith("/verify")
        ? new Response(JSON.stringify({ isValid: true }), { status: 200 })
        : new Response(JSON.stringify({ success: true, transaction: `0x${randomBytes(32).toString("hex")}`, network: "eip155:8453" }), { status: 200 }),
    );
    const pay = async (ip: string) => {
      const res = await check(ip, { "PAYMENT-SIGNATURE": await paymentHeader() });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("X-Payment-Status"), "settled");
      await drain();
    };
    // MCP の枠だけを使い切った IP は、check の枠を使い切っていないので数えない。
    await setCount(await ipRow("203.0.113.22", "mcp"), 100);
    await pay("203.0.113.22");
    assert.deepEqual(await usageRows("keyless_limit_paid_same_day"), []);
    const ip = "203.0.113.21";
    await setCount(await ipRow(ip, "check"), 1000);
    await pay(ip);
    assert.deepEqual(await usageRows("keyless_limit_paid_same_day"), [{ route: "rest:check", n: 1 }]);
    await pay(ip);
    assert.deepEqual(await usageRows("keyless_limit_paid_same_day"), [{ route: "rest:check", n: 1 }]);
    assert.equal((await check(ip)).status, 402, "the mark does not open the count again");
  });
}
