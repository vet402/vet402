// 名簿に載った受取先の売り手は、https:// を付けずに渡しても、付けた時と同じ BLOCK になる（TEST_DATABASE_URL 必須）。
// 名簿は本物の表から引く。口は GET /api/v1/check・POST /api/v1/check/batch・MCP check_x402_seller・safe_pay_plan。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("find-limit-url pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  delete process.env.KEYLESS_DAILY_X402;

  const BARE = "bare-url-1228.example/weather";
  const FULL = `https://${BARE}`;
  const KEY_ID = "12281228-1111-4111-8111-111111111111";
  const OWNER = "12281228-2222-4222-8222-222222222222";
  const PAY = "0x0000000000000000000000000000000000001228";

  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    __setCheckSellerCacheForTests(null);
    await getDb()!.execute(sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`);
    await dropKey();
  });

  async function dropKey() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`DELETE FROM api_keys WHERE id = ${KEY_ID}::uuid`);
    await getDb()!.execute(sql`DELETE FROM accounts WHERE id = ${OWNER}::uuid`);
  }

  async function seed(listed: boolean) {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const cache = await import("@/lib/api/check-seller-cache");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`);
    await dropKey();
    await db.insert(schema.accounts).values({ id: OWNER, email: "url-1228@example.com", plan: "pro" });
    await db.insert(schema.apiKeys).values({ id: KEY_ID, userId: OWNER, keyHash: "url-1228-hash", plan: "pro", ownerRelation: "external" });
    await db.insert(schema.x402Endpoints).values({
      id: "00000000-0000-4000-8000-000000001228",
      resourceKey: `GET ${FULL}`,
      resourceUrl: FULL,
      method: "GET",
      network: "eip155:8453",
      payTo: PAY,
      payeeId: `eip155:8453:${PAY}`,
      priceAmount: "1000",
      status: "active",
      canonicalUrl: FULL,
      resourceId: resourceId("GET", FULL),
    });
    if (listed) await db.insert(schema.customerLists).values({ apiKeyId: null, wallet: PAY, listType: "blacklist" });
    invalidateDecisionCache();
    cache.__resetCheckSellerLatencyHelpersForTests();
    cache.__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
  }

  async function mcp(name: string, url: string, args: Record<string, unknown> = {}) {
    const { POST } = await import("@/app/api/mcp/route");
    const res = await POST(
      new NextRequest("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          "x-real-ip": "203.0.113.28",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { ...args, url } } }),
      }),
    );
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    const json = JSON.parse(line ? line.slice(5) : text) as { result?: { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> } };
    assert.ok(json.result, text);
    return json.result;
  }

  async function answers(url: string) {
    const { GET } = await import("@/app/api/v1/check/route");
    const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const check = await GET(new NextRequest(`https://vet402.com/api/v1/check?${new URLSearchParams({ url })}`, { headers: { "x-real-ip": "203.0.113.28" } }));
    const batch = await handleCheckBatch(
      new Request("https://vet402.com/api/v1/check/batch", { method: "POST", body: JSON.stringify({ items: [{ url }] }) }),
      { apiKeyId: KEY_ID, plan: "pro" } as never,
      mcpDeps(),
    );
    const check_x402_seller = await mcp("check_x402_seller", url);
    const safe_pay_plan = await mcp("safe_pay_plan", url);
    assert.equal(check.status, 200);
    assert.equal(batch.status, 200);
    return {
      check: (await check.json()) as Record<string, unknown>,
      batch: ((await batch.json()) as { items: Record<string, unknown>[] }).items[0]!,
      check_x402_seller: check_x402_seller.structuredContent,
      safe_pay_plan: safe_pay_plan.structuredContent,
    };
  }

  const TIMES = new Set(["as_of", "receipt", "scored_at", "signature_envelope", "freshness"]);
  const still = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(still)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).filter(([k]) => !TIMES.has(k)).map(([k, x]) => [k, still(x)]))
        : v;

  for (const listed of [true, false]) {
    test(`a URL without https:// gets the answer of the https URL (payTo ${listed ? "on" : "not on"} the block list)`, async () => {
      await seed(listed);
      const bare = await answers(BARE);
      const full = await answers(FULL);
      assert.deepEqual(still(bare), still(full));
      for (const [mouth, doc] of Object.entries(bare)) {
        if (mouth === "safe_pay_plan") continue;
        assert.equal(doc.canonical_url, FULL, mouth);
        assert.equal(doc.recommendation === "BLOCK", listed, `${mouth}: ${doc.recommendation}`);
        assert.equal((doc.reason_codes as string[]).includes("operator_blacklist"), listed, mouth);
      }
    });
  }

  test("GET /api/v1/find takes limit and a URL without https://", async () => {
    await seed(false);
    const { GET } = await import("@/app/api/v1/find/route");
    const ask = async (query: string) => {
      const res = await GET(new NextRequest(`https://vet402.com/api/v1/find?${query}`, { headers: { "x-real-ip": "203.0.113.28" } }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const limited = await ask(`url=${BARE}&limit=7`);
    assert.equal(limited.status, 200, JSON.stringify(limited.body));
    assert.equal(limited.body.limit, 7);
    assert.equal(limited.body.input, FULL);
    assert.equal((await ask("q=weather&limit=11")).body.expected, "limit");
  });

  test("the other MCP tools that take a URL answer as for the https URL", async () => {
    await seed(false);
    const { getDb } = await import("@/lib/db/client");
    const { mcpDeps, setMcpDepsForTest } = await import("@/lib/mcp/deps");
    const { readPurchasedHosts, readSellerBoard, readSellerDetail, readSellerOtherChains } = await import("@/lib/sellers/reader");
    const { readHostExtras } = await import("@/lib/mcp/reads");
    const db = getDb()!;
    const network = { network: "eip155:8453", transaction: `0x${"ab".repeat(32)}` };
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    // 本番のキャッシュ（unstable_cache）は tsx の中で動かないので、読み手を直に渡す。外には出さず、行き先だけを記録する。
    setMcpDepsForTest({
      ...mcpDeps(),
      sellerPage: {
        board: () => readSellerBoard(db),
        detail: (h) => readSellerDetail(db, h),
        purchasedHosts: () => readPurchasedHosts(db),
        otherChains: (h) => readSellerOtherChains(db, h),
      },
      hostExtras: (h) => readHostExtras(db, h),
      lostSales: undefined,
      afterPay: () => ({
        now: () => new Date("2026-12-28T00:00:00.000Z"),
        proof: async () => ({ found: false, tx: network.transaction, network: network.network, status: "not_found", block: null, from: null, to: null, asset: null, amount: null, explorer: null, as_of: "2026-12-28T00:00:00.000Z", assets_read: [], ambiguous: false, payer_found: null }),
        listingsByUrl: async (url) => {
          asked.push(url);
          return [];
        },
        listingsByTx: async () => [],
        listingsByPayee: async () => [],
        delivery: async () => null,
      }),
    });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(input instanceof Request ? input.url : String(input));
      throw new Error("network is off in this test");
    }) as typeof fetch;
    try {
      const cases: [string, string, Record<string, unknown>][] = [
        ["check_my_x402_endpoint", BARE, {}],
        ["request_payment_approval", BARE, { max_usd: 1 }],
        ["check_after_payment", BARE, network],
        ["check_github_repo", "github.com/example/seller", {}],
      ];
      for (const [tool, url, args] of cases) {
        const run = async (u: string) => {
          asked.length = 0;
          const r = await mcp(tool, u, args);
          return { isError: r.isError, body: still(r.structuredContent), text: r.isError ? r.content[0]!.text : "", asked: [...asked] };
        };
        const bare = await run(url);
        assert.doesNotMatch(bare.text, /invalid_url|invalid_repo|invalid_github/, tool);
        assert.deepEqual(bare, await run(`https://${url}`), tool);
      }
    } finally {
      globalThis.fetch = realFetch;
      setMcpDepsForTest(null);
    }
  });
}
