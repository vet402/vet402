// 検索に出た全行を check に通すと BLOCK が 0（TEST_DATABASE_URL 必須）。
// 出荷内容の不一致・手動の名簿・盲検・複数のチェーン・同じ URL の別 method を、本物の表と本物の判定で通す。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find block parity (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;

  const BASE = "eip155:8453";
  const ARB = "eip155:42161";
  const USDC: Record<string, string> = { [BASE]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", [ARB]: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" };
  const SCHEMA = { type: "object", properties: { input: { properties: { queryParams: { type: "object", properties: {} } } }, output: { properties: { example: { temp: 1 } } } } };
  const LISTED = "0x" + "9".repeat(40);

  const load = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql, schema: await import("@/lib/db/schema") };
  };
  const wipe = async () => {
    const { db, sql } = await load();
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, customer_lists RESTART IDENTITY CASCADE`);
  };
  after(async () => {
    (await import("@/lib/api/check-seller-cache")).__setCheckSellerCacheForTests(null);
    await wipe();
  });

  let tx = 0;
  type Seed = { host: string; method?: string; network?: string; source?: string; payTo?: string; payee?: string; probe?: boolean; mismatch?: boolean; blindMismatch?: boolean };
  async function add(s: Seed) {
    const { db, schema } = await load();
    const { resourceId } = await import("@/lib/ids/canonical");
    const { host, method = "GET", network = BASE, source = "cdp_bazaar", probe = true } = s;
    const payTo = s.payTo ?? "0x" + (++tx).toString(16).padStart(40, "0");
    const url = `https://${host}/weather`;
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${host}/weather`, resourceUrl: url, canonicalUrl: url, resourceId: resourceId(method, url), source, network, method, payTo,
        payeeId: `${network}:${s.payee ?? payTo}`, description: "Weather forecast for a city.", priceAmount: "1000", declaredSchema: SCHEMA, status: "active",
      } as typeof schema.x402Endpoints.$inferInsert)
      .returning();
    if (probe) {
      for (const h of [1, 3]) {
        await db.insert(schema.x402L0Probes).values({
          endpointId: ep!.id, probedAt: new Date(Date.now() - h * 3_600_000), verdict: "pass", method, dialect: "x402v2", httpStatus: 402,
          has402Challenge: true, acceptsValid: true, priceConsistent: true, metadataConsistent: true,
        } as never);
      }
    }
    const buy = (hours: number, bad: boolean, blind: boolean) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id, attemptedAt: new Date(Date.now() - hours * 3_600_000), status: "settled", httpStatusPaid: 200, payloadNonEmpty: true,
        txHash: "0x" + (++tx).toString(16).padStart(64, "0"), network, payTo, asset: USDC[network], amountUnits: "1000", spentUnits: "1000",
        l2Schema: bad ? "mismatch" : "match",
        rawResponseMeta: { contentType: "application/json", l2: { missing: bad ? ["temp"] : [], reason: bad ? "missing_keys" : null, declarationHash: "d", responseHash: "r" } },
        ...(blind ? { blindUntil: new Date(Date.now() + 86_400_000) } : {}),
      } as never);
    for (const h of [30, 20, 10]) await buy(h, false, false);
    if (s.mismatch) await buy(2, true, false);
    if (s.blindMismatch) await buy(2, true, true);
    return String(ep!.id);
  }

  async function seed() {
    const { db, schema } = await load();
    await wipe();
    await add({ host: "good.example" });
    await add({ host: "bad.example", mismatch: true });
    await add({ host: "twin.example", method: "GET", mismatch: true });
    await add({ host: "twin.example", method: "POST", source: "seller_retest_request" });
    await add({ host: "chains.example" });
    await add({ host: "chains.example", network: ARB, source: "seller_retest_request", mismatch: true });
    await add({ host: "blind.example", blindMismatch: true });
    await add({ host: "listed.example", payTo: LISTED });
    await add({ host: "payee.example", payee: LISTED });
    await add({ host: "noprobe.example", probe: false });
    await db.insert(schema.customerLists).values({ apiKeyId: null, wallet: LISTED, listType: "blacklist" });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const cache = await import("@/lib/api/check-seller-cache");
    cache.__resetCheckSellerLatencyHelpersForTests();
    cache.__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
  }

  type Row = { url: string; network: string | null; check?: { recommendation: string | null; reason_codes: string[] }; call_with?: { method: string | null } };
  async function find(over: object = {}, query = "q=weather&limit=10") {
    const { db } = await load();
    const { handleFind } = await import("@/lib/find/find-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const res = await handleFind(
      new Request(`https://vet402.com/api/v1/find?${query}`),
      { db, findAlternatives: mcpDeps().findAlternatives!, ...over } as never,
      { allowLimit: true, completeUrl: true, shortRule: true },
    );
    assert.equal(res.status, 200);
    return (await res.json()) as { alternatives: Row[]; excluded_block?: number; no_match?: { reason: string } };
  }
  async function checkOf(row: Row) {
    const { getCheckSellerCached } = await import("@/lib/api/check-seller-cache");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    return getCheckSellerCached(mcpDeps(), { url: row.url, method: row.call_with?.method ?? undefined, network: row.network ?? undefined });
  }

  test("every row of find gets the same answer from check, and none is BLOCK", async () => {
    await seed();
    const body = await find();
    assert.ok(body.alternatives.length >= 4, JSON.stringify(body.alternatives.map((r) => r.url)));
    for (const row of body.alternatives) {
      const answer = await checkOf(row);
      assert.notEqual(answer.recommendation, "BLOCK", row.url);
      assert.deepEqual([row.check!.recommendation, row.check!.reason_codes], [answer.recommendation, answer.reason_codes], row.url);
    }
    const hosts = body.alternatives.map((r) => new URL(r.url).hostname);
    assert.equal(hosts.includes("bad.example"), false);
    assert.equal(hosts.includes("listed.example"), false, "a payee on the manual list");
    assert.ok(hosts.includes("good.example") && hosts.includes("noprobe.example"));
    // 代表が BLOCK でも、同じ URL の健全な出品（別の method・別の網）は残る。
    assert.equal(body.alternatives.find((r) => r.url.includes("twin"))?.call_with?.method, "POST");
    assert.equal(body.alternatives.find((r) => r.url.includes("chains"))?.network, BASE);
    assert.equal(hosts.includes("payee.example"), false, "a payee_id on the manual list");
    assert.equal(body.excluded_block, 5);
    const verdicts = body.alternatives.map((r) => r.check!.recommendation);
    assert.ok(verdicts.includes("ALLOW") && verdicts.includes("WARN"), verdicts.join());
    assert.deepEqual(verdicts, [...verdicts].sort(), "ALLOW rows first, WARN after");
  });

  test("without the check the same data does return BLOCK rows", async () => {
    await seed();
    const body = await find({ checkRows: async () => new Map() });
    const answers = await Promise.all(body.alternatives.map(checkOf));
    const blocked = answers.filter((a) => a.recommendation === "BLOCK");
    assert.ok(blocked.length >= 2);
    assert.ok(blocked.some((a) => a.reason_codes.includes("l2_mismatch")) && blocked.some((a) => a.reason_codes.includes("operator_blacklist")));
  });

  test("MCP find_x402_sellers: tested and untested rows are not BLOCK either", async () => {
    await seed();
    const { db, sql } = await load();
    const id = await add({ host: "fresh.example", payTo: LISTED });
    await db.execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id = ${id}::uuid`);
    const { findSellers } = await import("@/lib/mcp/tools");
    const { findSellersOutput } = await import("@/lib/mcp/schemas");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const out = await findSellers(mcpDeps(), { query: "weather", limit: 10 });
    assert.ok(typeof out === "object" && "sellers" in out);
    const parsed = findSellersOutput.safeParse(out);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.equal(JSON.stringify(out).includes("fresh.example"), false);
    assert.ok(out.sellers.length >= 3 && out.excluded_block! >= 3);
    for (const row of [...out.sellers, ...out.untested] as Row[]) assert.notEqual((await checkOf(row)).recommendation, "BLOCK", row.url);
  });

  test("with the Protect evidence switched on, find and check still give the same answer", async () => {
    await seed();
    const { db, sql } = await load();
    const evidence = await import("@/lib/protect/request-evidence");
    await db.execute(sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes RESTART IDENTITY CASCADE`);
    const hex = (n: number, len: number) => "0x" + n.toString(16).padStart(len, "0");
    for (let i = 1; i <= 6; i++) {
      await db.execute(sql`
        INSERT INTO protect_outcomes (type, idempotency_key, payment_info_hash, lane, chain, token, receiver, origin, amount, verdict, reason_codes, void_tx_hash, decided_at, affiliated, key_id, signature, body_jcs)
        VALUES ('protect_outcome.v1', ${hex(i, 64)}, ${hex(100 + i, 64)}, 'lite', ${BASE}, ${USDC[BASE]}, ${hex(7, 40)}, 'good.example/weather', '1000000', 'fail', '[]'::jsonb, ${hex(200 + i, 64)}, now() - ${i}::int * interval '1 hour', false, 'kid1', '0xab', '{}')`);
      await db.execute(sql`
        INSERT INTO protect_outcome_payers_internal (outcome_id, payer_key, resolution, resolved_at)
        SELECT id, ${"payer-" + (i % 3)}, 'tier1_tx', now() FROM protect_outcomes WHERE idempotency_key = ${hex(i, 64)}`);
    }
    evidence.__setAffiliatedCacheForTests({ ok: true, receivers: new Set(), payerKeys: new Set(), paymentInfoHashes: new Set() });
    process.env.PROTECT_RANKING_BLEND_ENABLED = "1";
    try {
      const direct = await checkOf({ url: "https://good.example/weather", network: BASE, call_with: { method: "GET" } });
      assert.equal(direct.recommendation, "BLOCK", "the evidence turns this ALLOW into a BLOCK");
      assert.ok(direct.reason_codes.includes("protect_high_failure_rate"));
      const body = await find();
      assert.equal(body.alternatives.some((r) => r.url.includes("good.example")), false);
      assert.ok(body.alternatives.length >= 3);
      for (const row of body.alternatives) {
        const answer = await checkOf(row);
        assert.deepEqual([row.check!.recommendation, row.check!.reason_codes], [answer.recommendation, answer.reason_codes], row.url);
      }
    } finally {
      delete process.env.PROTECT_RANKING_BLEND_ENABLED;
      evidence.__resetAffiliatedCacheForTests();
      await db.execute(sql`TRUNCATE protect_outcome_payers_internal, protect_outcomes RESTART IDENTITY CASCADE`);
    }
  });

  test("a row whose URL resolves to another listing gets that listing's verdict", async () => {
    await wipe();
    const primary = await add({ host: "pair.example", mismatch: true });
    const other = await add({ host: "pair.example", source: "seller_retest_request", probe: false });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const { checkFindRows } = await import("@/lib/find/find-checks");
    const row = (observatoryId: string) => ({ observatoryId, url: "https://pair.example/weather", method: "GET", network: BASE });
    const answer = await checkOf({ url: "https://pair.example/weather", network: BASE, call_with: { method: "GET" } });
    const got = await checkFindRows([row(primary), row(other)]);
    for (const id of [primary, other]) assert.deepEqual([got.get(id)!.recommendation, got.get(id)!.reason_codes], [answer.recommendation, answer.reason_codes]);
  });

  test("thirty of the same search at once read each verdict once, and a blind purchase stays out of it", async () => {
    await seed();
    const { __setDbForTests } = await import("@/lib/db/client");
    const { db } = await load();
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    let queries = 0;
    const counted = new Proxy(db as object, {
      get: (t, k) => {
        const v = Reflect.get(t, k, t);
        if (typeof v !== "function") return v;
        if (k === "execute" || k === "select") return (...a: unknown[]) => { queries++; return (v as (...x: unknown[]) => unknown).apply(t, a); };
        return (v as (...x: unknown[]) => unknown).bind(t);
      },
    });
    __setDbForTests(counted);
    try {
      invalidateDecisionCache();
      await find({ db: counted });
      const one = queries;
      invalidateDecisionCache();
      queries = 0;
      const bodies = await Promise.all(Array.from({ length: 30 }, () => find({ db: counted })));
      assert.ok(one > 20, `one search reads the verdicts (${one})`);
      assert.ok(queries < one * 6, `30 at once: ${queries} queries, one alone: ${one}`);
      const shown = (b: (typeof bodies)[number]) => b.alternatives.map((r) => [r.url, r.check!.recommendation, r.check!.reason_codes]);
      for (const b of bodies) assert.deepEqual(shown(b), shown(bodies[0]!));
      const blind = bodies[0]!.alternatives.find((r) => r.url.includes("blind"))!;
      assert.equal(blind.check!.recommendation, "ALLOW");
      assert.equal(blind.check!.reason_codes.includes("l2_mismatch"), false);
    } finally {
      __setDbForTests(null);
    }
  });

  test("GET /api/v1/paid/find: when every seller is BLOCK nothing is settled", async () => {
    await wipe();
    await add({ host: "bad.example", mismatch: true });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const { NextRequest } = await import("next/server");
    const { handlePaidFind } = await import("@/lib/paid-find/handler");
    const { createMemoryPaymentStore } = await import("@/lib/payments/core/store-memory");
    const { signedFindPayment, withPaidFindEnv } = await import("./helpers/paid-find-payment");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { handleFind } = await import("@/lib/find/find-handler");
    const { db } = await load();
    const pay = async (nonce: string) => {
      let settles = 0;
      const store = createMemoryPaymentStore();
      const payment = await signedFindPayment(nonce);
      const res = await withPaidFindEnv(() =>
        handlePaidFind(new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", { headers: { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(payment)).toString("base64") } }), {
          handleFind: (req: Request) => handleFind(req, { db, findAlternatives: mcpDeps().findAlternatives! } as never),
          paymentStore: store,
          verifyPayment: async () => ({ isValid: true, payer: payment.payload.authorization.from }),
          settlePayment: async () => {
            settles++;
            return { kind: "settled" as const, result: { success: true, transaction: "0x" + "ab".repeat(32), network: BASE, payer: payment.payload.authorization.from } };
          },
        } as never),
      );
      return { res, body: (await res.json()) as Record<string, unknown> & { alternatives: unknown[] }, settles, ledger: store.ledger.size };
    };
    const blocked = await pay("41");
    assert.equal(blocked.res.status, 200);
    assert.deepEqual([blocked.body.alternatives.length, blocked.body.excluded_block, blocked.body.charged], [0, 1, false]);
    assert.deepEqual([blocked.settles, blocked.ledger], [0, 0]);
    // 同じ口で、薦められる売り手がいれば課金される（上の 0 が、口が壊れているための 0 でない事）。
    await add({ host: "good.example" });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const sold = await pay("42");
    assert.deepEqual([sold.res.status, sold.body.alternatives.length, sold.settles], [200, 1, 1]);
  });

  test("a payee_id that changes to a listed one while the verdict is cached is left out, as in check", async () => {
    await wipe();
    const id = await add({ host: "moved.example" });
    const { db, sql, schema } = await load();
    await db.insert(schema.customerLists).values({ apiKeyId: null, wallet: LISTED, listType: "blacklist" });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    assert.equal((await find()).alternatives.length, 1, "the verdict is now in the cache");
    await db.execute(sql`UPDATE x402_endpoints SET payee_id = ${`${BASE}:${LISTED}`} WHERE id = ${id}::uuid`);
    const answer = await checkOf({ url: "https://moved.example/weather", network: BASE, call_with: { method: "GET" } });
    assert.equal(answer.recommendation, "BLOCK");
    const body = await find();
    assert.deepEqual([body.alternatives.length, body.excluded_block], [0, 1]);
  });

  test("when every seller is BLOCK the answer says so", async () => {
    await wipe();
    await add({ host: "bad.example", mismatch: true });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const body = await find();
    assert.deepEqual([body.alternatives.length, body.excluded_block, body.no_match!.reason], [0, 1, "blocked_by_check"]);
  });
}
