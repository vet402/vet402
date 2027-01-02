// find-words-0102: URL の query にだけ通貨の組がある掲載を、本物の SQL で読む（TEST_DATABASE_URL 必須）。買って届いた物も、まだ試していない物も。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-words-0102 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const BASE = "eip155:8453";
  const load = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql, schema: await import("@/lib/db/schema") };
  };
  const wipe = async () => {
    const { db, sql } = await load();
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases RESTART IDENTITY CASCADE`);
  };
  after(async () => {
    (await import("@/lib/api/check-seller-cache")).__setCheckSellerCacheForTests(null);
    await wipe();
  });

  let n = 0;
  async function add(url: string, bought: boolean) {
    const { db, schema } = await load();
    const { resourceId } = await import("@/lib/ids/canonical");
    const payTo = "0x" + (++n).toString(16).padStart(40, "0");
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: url.slice(8).split("?")[0]!, resourceUrl: url, canonicalUrl: url, resourceId: resourceId("GET", url), source: "cdp_bazaar", network: BASE, method: "GET", payTo,
        payeeId: `${BASE}:${payTo}`, description: null, priceAmount: "1000", status: "active",
      } as typeof schema.x402Endpoints.$inferInsert)
      .returning();
    if (!bought) return;
    await db.insert(schema.x402L1Purchases).values({
      endpointId: ep!.id, attemptedAt: new Date(Date.now() - 3_600_000), status: "settled", httpStatusPaid: 200, payloadNonEmpty: true,
      txHash: "0x" + (++n).toString(16).padStart(64, "0"), network: BASE, payTo, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amountUnits: "1000", spentUnits: "1000",
      l2Schema: "undeclared", rawResponseMeta: { contentType: "application/json" },
    } as never);
  }

  test("通貨の組が query にだけある掲載を読む。組でない from と to は読まない", async () => {
    await wipe();
    await add("https://pair.example/api/quote?from=USDT&to=NGN&amount=100", true);
    await add("https://trip.example/api/quote?from=Tokyo-Station&to=NGN", true);
    await add("https://swap.example/api/quote?from=USDC&to=USDT", true);
    await add("https://new.example/api/quote?base=USD&quote=NGN", false);
    const { db } = await load();
    const { readFindAlternatives } = await import("@/lib/find/reads");
    const { readFindUntested } = await import("@/lib/mcp/reads");
    const { readPlanOfJob } = await import("@/lib/find/pool");
    const { jobOf } = await import("@/lib/find/terms");
    const plan = readPlanOfJob(jobOf("USD NGN exchange rate"));
    const hosts = (rows: { url: string }[]) => rows.map((r) => new URL(r.url).host).sort();
    const opts = { limit: 50, minDeliveredPct: 80, windowDays: 30, pathRegex: plan.pathRegex };
    assert.deepEqual(hosts((await readFindAlternatives(db as never, plan.likes[0]!, { ...opts, fxPairInUrl: plan.fxPairInUrl })).listings), ["pair.example", "swap.example"], "通貨かどうかは、読んだ後の合い方が見る");
    assert.deepEqual(hosts((await readFindAlternatives(db as never, plan.likes[0]!, opts)).listings), []);
    assert.deepEqual(hosts(await readFindUntested(db as never, plan.likes[0]!, { pathRegex: plan.pathRegex!, fxPairInUrl: true })), ["new.example"]);

    const cache = await import("@/lib/api/check-seller-cache");
    cache.__resetCheckSellerLatencyHelpersForTests();
    cache.__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/v1/find/route");
    const res = await GET(new NextRequest("https://vet402.com/api/v1/find?q=USD%20NGN%20exchange%20rate&limit=10", { headers: { "x-forwarded-for": "203.0.113.8" } }));
    const a = (await res.json()) as { alternatives: { url: string; pair?: string }[]; untested?: { url: string }[] };
    assert.deepEqual(a.alternatives.map((r) => [new URL(r.url).host, r.pair]), [["pair.example", "USDT/NGN"]]);
    assert.deepEqual(hosts(a.untested ?? []), ["new.example"]);
  });
}
