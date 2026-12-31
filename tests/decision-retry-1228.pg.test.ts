// 判定の Idempotency-Key: 同じ引数なら保存した答え、引数か名簿が変われば計算し直す。TEST_DATABASE_URL 必須。
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision retry (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  delete process.env.KEYLESS_DAILY_X402;
  const PAY = `0x${"0abc".padStart(40, "0")}`;
  const BUYER = `0x${"0def".padStart(40, "0")}`;
  const URL_A = "https://retry-1228.example/weather";
  const OBS = "00000000-0000-4000-8000-000000001228";
  let rid = "";
  let key = { id: "", key: "" };
  let seq = 0;

  const ctx = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  };
  const ask = async (query: string, idem: string | null, keyed = true) => {
    const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    seq += 1;
    const headers: Record<string, string> = { "x-real-ip": `203.0.113.${seq}` };
    if (keyed) headers.authorization = `Bearer ${key.key}`;
    if (idem) headers["idempotency-key"] = idem;
    const res = await GET(new NextRequest(`http://localhost/api/v1/resources/${rid}/decision?${query}`, { headers }), {
      params: Promise.resolve({ resourceId: rid }),
    });
    const body = (await res.json()) as { recommendation: string; reason_codes: string[] };
    return { status: res.status, body, replay: res.headers.get("Idempotent-Replay"), cache: res.headers.get("Cache-Control") };
  };
  const block = async (wallet: string, apiKeyId: string | null) => {
    const { db, sql } = await ctx();
    await db.execute(sql`INSERT INTO customer_lists (api_key_id, wallet, list_type) VALUES (${apiKeyId}::uuid, ${wallet}, 'blacklist')`);
  };

  // 外へ出さない: 判定に使わない受取人スコアの読み（RPC・Blockscout）には、残高 0・取引なしを返す。
  const originalFetch = globalThis.fetch;

  /** この鍵の今月の使用量（持ち主の無い鍵は鍵の id で数える）。 */
  const usage = async (): Promise<number> => {
    const { db, sql } = await ctx();
    const { rowsOf } = await import("@/lib/settlements/upsert");
    return rowsOf<{ n: number }>(await db.execute(sql`SELECT coalesce(sum(count), 0)::int AS n FROM owner_usage WHERE user_id = ${key.id}`))[0]!.n;
  };
  /** 枠を戻すのは応答の後なので、少し待って落ち着いた値を見る。 */
  const usageBecomes = async (expected: number, label: string) => {
    for (let i = 0; i < 40 && (await usage()) !== expected; i += 1) await new Promise((r) => setTimeout(r, 25));
    assert.equal(await usage(), expected, label);
  };

  /** 枠を数える試験は新しい鍵で行う。前の試験の答えの後に戻る枠が混ざらず、0 から数えられる。 */
  const withFreshKey = async (run: () => Promise<void>) => {
    const { db, sql } = await ctx();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const shared = key;
    key = await createApiKey({ name: "retry-1228-usage" });
    try {
      assert.equal(await usage(), 0);
      await run();
    } finally {
      await db.execute(sql`DELETE FROM owner_usage WHERE user_id = ${key.id}`);
      await db.execute(sql`DELETE FROM api_keys WHERE id = ${key.id}::uuid`);
      key = shared;
    }
  };

  before(async () => {
    globalThis.fetch = async (_url, init) =>
      Response.json(
        init?.method === "POST"
          ? { jsonrpc: "2.0", id: 1, result: `0x${"0".repeat(64)}` }
          : { items: [], next_page_params: null, status: "0", message: "No transactions found", result: [] },
      );
    const { db } = await ctx();
    const schema = await import("@/lib/db/schema");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { createApiKey } = await import("@/lib/db/api-keys");
    rid = resourceId("GET", URL_A);
    await db.insert(schema.x402Endpoints).values({
      id: OBS, resourceKey: `GET ${URL_A}`, resourceUrl: URL_A, method: "GET", network: "eip155:8453",
      payTo: PAY, payeeId: `eip155:8453:${PAY}`, priceAmount: "1000", status: "active", canonicalUrl: URL_A, resourceId: rid,
    });
    key = await createApiKey({ name: "retry-1228" });
  });
  beforeEach(async () => {
    const { db, sql } = await ctx();
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    await db.execute(sql`TRUNCATE customer_lists, ip_rate_limits`);
    invalidateDecisionCache();
  });
  after(async () => {
    globalThis.fetch = originalFetch;
    const { db, sql } = await ctx();
    await db.execute(sql`TRUNCATE customer_lists, ip_rate_limits`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE id = ${OBS}::uuid`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${key.id}::uuid`);
  });

  test("同じ引数の再送は保存した答え。鍵つきは private, no-store、鍵なしは付けない", async () => {
    const first = await ask("role=payer", "same-args-1228");
    assert.equal(first.status, 200);
    assert.equal(first.replay, null);
    const again = await ask("role=payer", "same-args-1228");
    assert.equal(again.replay, "true");
    assert.deepEqual(again.body.reason_codes, first.body.reason_codes);
    assert.equal(first.cache, "private, no-store");
    assert.equal(again.cache, "private, no-store");
    assert.equal((await ask("role=payer", null, false)).cache, null);
  });

  test("allow_without_l1 と caller_dialect を変えた再送は計算し直す", async () => {
    const queries = ["role=payer&allow_without_l1=true", "role=payer", "role=payer&caller_dialect=v1", "role=payer&caller_dialect=v2",
      "role=payer&allow_without_l1=true&caller_dialect=v1"];
    for (const q of queries) assert.equal((await ask(q, "args-1228")).replay, null, q);
    for (const q of queries) assert.equal((await ask(q, "args-1228")).replay, "true", q);
  });

  for (const scope of ["own", "global"] as const) {
    test(`間に止める登録（${scope}）が入った再送は BLOCK で答える`, async () => {
      const idem = `list-${scope}-1228`;
      assert.notEqual((await ask("role=payer&allow_without_l1=true", idem)).body.recommendation, "BLOCK");
      await block(PAY, scope === "own" ? key.id : null);
      const after = await ask("role=payer&allow_without_l1=true", idem);
      assert.equal(after.replay, null);
      assert.equal(after.body.recommendation, "BLOCK");
      assert.ok(after.body.reason_codes.includes("operator_blacklist"));
    });
  }

  test("role=payee は支払元の登録も見直す", async () => {
    const q = `role=payee&payer=${BUYER}`;
    const first = await ask(q, "payee-1228");
    assert.equal(first.status, 200);
    assert.ok(!first.body.reason_codes.includes("operator_blacklist"));
    await block(BUYER, key.id);
    const next = await ask(q, "payee-1228");
    assert.equal(next.replay, null);
    assert.equal(next.body.recommendation, "BLOCK");
  });

  test("名簿を読めない再送は保存した答えを返さず 503", () => withFreshKey(async () => {
    await ask("role=payer", "unreadable-1228");
    await usageBecomes(1, "最初の答え");
    const { ManualListLookupSession } = await import("@/lib/decision/manual-list-enforce");
    const original = ManualListLookupSession.prototype.ensurePolicies;
    ManualListLookupSession.prototype.ensurePolicies = async () => {
      throw new Error("manual_list_unavailable");
    };
    try {
      const res = await ask("role=payer", "unreadable-1228");
      assert.equal(res.status, 503);
      assert.equal(res.replay, null);
      // 503 で取った枠は応答の後に戻る。
      await usageBecomes(1, "503 の後");
    } finally {
      ManualListLookupSession.prototype.ensurePolicies = original;
    }
  }));

  test("再送は枠を使わない。名簿の追加と削除の後も、2 回目の再送は計算し直した答えを返す", () => withFreshKey(async () => {
    const { db, sql } = await ctx();
    const q = "role=payer&allow_without_l1=true";
    const idem = "usage-1228";
    let used = 0;
    const step = async (label: string, blocked: boolean) => {
      const fresh = await ask(q, idem);
      assert.equal(fresh.replay, null, label);
      assert.equal(fresh.body.reason_codes.includes("operator_blacklist"), blocked, label);
      used += 1;
      await usageBecomes(used, label);
      for (let i = 0; i < 2; i += 1) {
        const again = await ask(q, idem);
        assert.equal(again.replay, "true", label);
        assert.equal(again.body.recommendation, fresh.body.recommendation, label);
        await usageBecomes(used, `${label} の再送`);
      }
    };
    await step("最初", false);
    await block(PAY, key.id);
    await step("登録の後", true);
    await db.execute(sql`TRUNCATE customer_lists`);
    await step("削除の後", false);
  }));

  test("鍵が違う 401 と枠が尽きた 429 も private, no-store", async () => {
    const { db, sql } = await ctx();
    const good = key;
    key = { ...good, key: "vk_not_a_key" };
    const denied = await ask("role=payer", null);
    key = good;
    assert.equal(denied.status, 401);
    assert.equal(denied.cache, "private, no-store");
    await ask("role=payer", null);
    await db.execute(sql`UPDATE owner_usage SET count = 1000000000 WHERE user_id = ${key.id}`);
    const spent = await ask("role=payer", null);
    await db.execute(sql`DELETE FROM owner_usage WHERE user_id = ${key.id}`);
    assert.equal(spent.status, 429);
    assert.equal(spent.cache, "private, no-store");
  });
}
