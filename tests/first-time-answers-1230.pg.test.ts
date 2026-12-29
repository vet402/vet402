// 初めて使った AI が詰まった所のうち、DB の要る物（2026-12-30・10 巡目 249・253・257・259・273・274）。TEST_DATABASE_URL 必須。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("first time answers (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const BASE = "eip155:8453";
  const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const STELLAR = "stellar:pubnet";
  const ASSET: Record<string, string> = {
    [BASE]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    [SOL]: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    [STELLAR]: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  };
  const SOL_PAYEE = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
  const load = async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql, schema: await import("@/lib/db/schema") };
  };
  const wipe = async () => {
    const { db, sql } = await load();
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, customer_lists RESTART IDENTITY CASCADE`);
  };
  let n = 0;
  type Buy = { network?: string; payTo?: string; amount?: string; blind?: boolean; ok?: boolean };
  async function add(url: string, o: { description?: string; network?: string; payTo?: string; buys?: Buy[] } = {}) {
    const { db, schema } = await load();
    const { resourceId, endpointHash, payeeId } = await import("@/lib/ids/canonical");
    const network = o.network ?? BASE;
    const payTo = o.payTo ?? "0x" + (++n).toString(16).padStart(40, "0");
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: url.slice(8), resourceUrl: url, canonicalUrl: url, resourceId: resourceId("GET", url), endpointHash: endpointHash(url), source: "cdp_bazaar", network, method: "GET", payTo,
        payeeId: payeeId(network, payTo), description: o.description ?? "Flight status", priceAmount: "10000", priceAsset: ASSET[network], status: "active",
      } as typeof schema.x402Endpoints.$inferInsert)
      .returning();
    for (const h of [1, 3])
      await db.insert(schema.x402L0Probes).values({ endpointId: ep!.id, probedAt: new Date(Date.now() - h * 3_600_000), verdict: "pass", method: "GET", dialect: "x402v2", httpStatus: 402, has402Challenge: true, acceptsValid: true, priceConsistent: true, metadataConsistent: true } as never);
    for (const [i, b] of (o.buys ?? []).entries()) {
      const net = b.network ?? network;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id, attemptedAt: new Date(Date.now() - (i + 2) * 3_600_000), status: "settled", httpStatusPaid: b.ok === false ? 500 : 200, payloadNonEmpty: b.ok !== false,
        txHash: "0x" + (++n).toString(16).padStart(64, "0"), network: net, payTo: b.payTo ?? payTo, asset: ASSET[net], amountUnits: b.amount ?? "10000", spentUnits: b.amount ?? "10000",
        ...(b.blind ? { blindUntil: new Date(Date.now() + 86_400_000) } : {}),
      } as never);
    }
    return String(ep!.id);
  }
  before(async () => {
    (await import("@/lib/api/check-seller-cache")).__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
    (await import("@/lib/util/after-response")).setAfterResponseSchedulerForTest(() => 0);
    await wipe();
  });
  after(async () => {
    (await import("@/lib/api/check-seller-cache")).__setCheckSellerCacheForTests(null);
    await wipe();
  });
  type Json = Record<string, unknown> & { summary: { answer: string; next: string; do: string }; related_listings?: { url: string; relation: string; recommendation?: string }[]; recommendation: string | null };
  const check = async (url: string): Promise<Json> => {
    const { GET } = await import("@/app/api/v1/check/route");
    const res = await GET(new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}`, { headers: { "x-forwarded-for": "198.51.100.7" } }));
    const text = await res.text();
    assert.equal(res.status, 200, text.slice(0, 300));
    return JSON.parse(text) as Json;
  };

  test("259: 掲載はあるが買った記録の無い URL に、同じホストで届いた掲載だけを添える", async () => {
    await wipe();
    await add("https://air.example/v1/flights/UAL123", { buys: [{}, {}] });
    await add("https://air.example/v1/flights/AAL9");
    await add("https://other.example/v1/flights/UAL123", { buys: [{}] });
    await add("https://air.example/v1/flights/DAL100");
    const b = await check("https://air.example/v1/flights/DAL100");
    assert.deepEqual((b.related_listings ?? []).map((r) => r.url), ["https://air.example/v1/flights/UAL123"]);
    await add("https://air.example/v1/flights/SWA5", { buys: [{}] });
    assert.equal((await check("https://air.example/v1/flights/DAL100")).related_listings!.length, 1);
    // 自分の記録がある URL には足さない。
    assert.equal((await check("https://air.example/v1/flights/UAL123")).related_listings?.length ?? 0, 0);
  });

  test("274: 経路の型の掲載に当てはまる URL は、記録が型の物だと要約で言い、判定は付けない", async () => {
    await wipe();
    await add("https://tok.example/v1/token/:solana_address", { description: "Token risk", buys: [{}, {}] });
    const b = await check(`https://tok.example/v1/token/${ASSET[SOL]}`);
    assert.equal(b.recommendation, null);
    assert.match(b.summary.answer, /It lists a path pattern this URL fits, in related_listings\./);
    assert.match(b.summary.next, /it is no verdict on your URL\./);
    const [r] = b.related_listings!;
    assert.equal(r!.relation, "path_template");
    assert.equal(typeof r!.recommendation, "string");
    assert.doesNotMatch((await check("https://nobody.example/v1/x")).summary.answer, /path pattern/);
  });

  test("273: 2 番目より後の網の受取先でも引ける。まだ公開しない購入の受取先は出さない", async () => {
    await wipe();
    const id = await add("https://sol.example/v1/price", { buys: [{}, { network: SOL, payTo: SOL_PAYEE }] });
    const { resolve } = await import("@/lib/resolve/lookup");
    const r = await resolve(SOL_PAYEE);
    assert.deepEqual((r.endpoints ?? []).map((e) => e.observatory_id), [id]);
    assert.deepEqual(r.payees, [{ payee_id: `${SOL}:${SOL_PAYEE}`, endpoints: 1 }]);
    const HIDDEN = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
    await add("https://hid.example/v1/price", { buys: [{ network: SOL, payTo: HIDDEN, blind: true }] });
    assert.equal((await resolve(HIDDEN)).endpoints?.length ?? 0, 0);
    // 先頭の受取先と購入の受取先が同じ掲載は 1 回だけ。
    const own = "0x" + "a".repeat(40);
    await add("https://one.example/v1/price", { payTo: own, buys: [{}] });
    assert.equal((await resolve(own)).endpoints!.length, 1);
  });

  test("253: 文字の答えは Stellar の USDC を記号と小数の額で書く", async () => {
    await wipe();
    const payTo = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
    await add("https://star.example/v1/price", { network: STELLAR, payTo, buys: [{}, {}] });
    const { GET } = await import("@/app/check/text/route");
    const text = await (await GET(new NextRequest("https://vet402.com/check/text", { headers: { "x-real-ip": "198.51.100.9", "x-vet402-check-target": "https://star.example/v1/price" } }))).text();
    assert.match(text, /^Price: 0\.01 USDC on Stellar, /m);
    assert.match(text, /^In the 402: .* amount 100000\./m); // 402 の側は 7 桁のまま
  });

  test("249・257: GET /api/v1/find も、まだ払っていない掲載を分けて出す", async () => {
    await wipe();
    await add("https://paid.example/v1/transcribe", { description: "Transcribe audio to text", buys: [{}, {}, {}] });
    await add("https://fresh.example/v1/transcribe", { description: "Transcribe audio to text" });
    const { GET } = await import("@/app/api/v1/find/route");
    const res = await GET(new NextRequest("https://vet402.com/api/v1/find?q=transcribe%20audio", { headers: { "x-forwarded-for": "198.51.100.8" } }));
    const b = (await res.json()) as { alternatives: { url: string }[]; untested?: { url: string }[] };
    assert.deepEqual(b.alternatives.map((a) => a.url), ["https://paid.example/v1/transcribe"]);
    assert.deepEqual(b.untested?.map((a) => a.url), ["https://fresh.example/v1/transcribe"]);
  });

  test("同じ中身の掲載 2 つは、find・MCP・check・文字の頁のどれでも同じ答えになる", async () => {
    await wipe();
    const text = { description: "Transcribe audio to text" };
    await add("https://aaa.example/v1/transcribe", text);
    await add("https://bbb.example/v1/transcribe", { ...text, buys: [{ blind: true }, { blind: true, ok: false }] });
    const { GET: findGET } = await import("@/app/api/v1/find/route");
    const { GET: textGET } = await import("@/app/check/text/route");
    const { POST: mcpPOST } = await import("@/app/api/mcp/route");
    const ip = (n: number) => ({ "x-forwarded-for": `198.51.100.${n}`, "x-real-ip": `198.51.100.${n}` });
    const f = await (await findGET(new NextRequest("https://vet402.com/api/v1/find?q=transcribe%20audio", { headers: ip(20) }))).json();
    const m = await (await mcpPOST(new NextRequest("https://vet402.com/api/mcp", { method: "POST", headers: { ...ip(21), "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_x402_sellers", arguments: { query: "transcribe audio" } } }) }))).text();
    const mcpRows = (JSON.parse(m.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as { result: { structuredContent: { untested: { url: string }[] } } }).result.structuredContent;
    assert.equal(f.untested.length, 2);
    assert.equal(mcpRows.untested.length, 2);
    /** 掲載ごとに違って当たり前の物（住所・番号・受取先・時刻）を伏せて比べる。 */
    const plain = (v: unknown) => JSON.stringify(v).replace(/(?:aaa|bbb)\.example/g, "H").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/0x[0-9a-f]{40,64}/g, "HEX").replace(/[0-9a-f]{64}/g, "HASH").replace(/\d{4}-\d\d-\d\d[T ][0-9:.]+Z?/g, "T").replace(/"(?:signature|keyId)":"[^"]*"/g, "");
    const pair = (rows: { url: string }[]) => ["aaa", "bbb"].map((h) => plain(rows.find((r) => r.url.includes(h))));
    for (const [a, b] of [pair(f.untested), pair(mcpRows.untested)]) assert.equal(a, b);
    const checked = await Promise.all(["aaa", "bbb"].map((h) => check(`https://${h}.example/v1/transcribe`)));
    assert.equal(plain(checked[0]), plain(checked[1]));
    const pages = await Promise.all(["aaa", "bbb"].map(async (h, i) => (await textGET(new NextRequest("https://vet402.com/check/text", { headers: { ...ip(22 + i), "x-vet402-check-target": `https://${h}.example/v1/transcribe` } }))).text()));
    assert.equal(plain(pages[0]), plain(pages[1]));
    for (const said of [JSON.stringify(f), m, JSON.stringify(checked), pages.join()]) assert.doesNotMatch(said, /has not paid|has no record|has not signed|so far|never paid|not paid yet/i);
  });
}
