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

  test("when every seller is BLOCK the answer says so", async () => {
    await wipe();
    await add({ host: "bad.example", mismatch: true });
    (await import("@/lib/decision/decide")).invalidateDecisionCache();
    const body = await find();
    assert.deepEqual([body.alternatives.length, body.excluded_block, body.no_match!.reason], [0, 1, "blocked_by_check"]);
  });
}
