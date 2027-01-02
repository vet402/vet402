// /find/<言葉> と /tx/<網>/<取引> が、/api/v1/find・/api/v1/after-pay と同じ答え・同じ枠を通る事を、本物の route と DB で確かめる。
// RPC は fetch を差し替えた偽物。Run: TEST_DATABASE_URL=postgresql://localhost/<使い捨て> npx tsx --test --test-force-exit --test-concurrency=1 tests/short-urls-1228.pg.test.ts
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("short urls (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.BASE_RPC_URL = "https://rpc.test.invalid/base";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "short-urls-pepper";

  const SELLER = `0x${"2".repeat(40)}`;
  const PAYER = `0x${"1".repeat(40)}`;
  const TX = `0x${"ab".repeat(32)}`;
  const BASE = "eip155:8453";
  const pad = (a: string) => `0x${a.slice(2).padStart(64, "0")}`;

  // ---- 外への読みは全部ここを通る ----
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const answer = (method: string) => {
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_blockNumber") return "0x99";
    if (method === "eth_getBlockByNumber") return { number: "0x9", timestamp: "0x694f8c80", hash: TX, transactions: [] };
    if (method === "eth_getTransactionReceipt")
      return {
        transactionHash: TX, transactionIndex: "0x0", blockHash: TX, blockNumber: "0x9", from: PAYER, to: USDC, cumulativeGasUsed: "0x1", gasUsed: "0x1", contractAddress: null,
        logsBloom: "0x", status: "0x1", type: "0x2", effectiveGasPrice: "0x1",
        logs: [{ address: USDC, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", pad(PAYER), pad(SELLER)], data: `0x${(7000).toString(16).padStart(64, "0")}`, blockNumber: "0x9", transactionHash: TX, transactionIndex: "0x0", blockHash: TX, logIndex: "0x0", removed: false }],
      };
    throw new Error(`unexpected ${method}`);
  };
  before(() => {
    globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
      const url = String(input instanceof Request ? input.url : input);
      assert.ok(url.startsWith("https://rpc.test.invalid/"), `外へ出た: ${url}`);
      const body = JSON.parse(input instanceof Request ? await input.text() : (init?.body ?? "")) as { id: number; method: string } | { id: number; method: string }[];
      const one = (b: { id: number; method: string }) => (calls.push(b.method), { jsonrpc: "2.0", id: b.id, result: answer(b.method) });
      return Response.json(Array.isArray(body) ? body.map(one) : one(body));
    }) as typeof fetch;
  });

  const pending: Array<() => Promise<unknown>> = [];
  async function env() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    return { db: getDb()!, sql };
  }
  const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
  async function wipe() {
    const { db, sql } = await env();
    await db.execute(sql`TRUNCATE x402_l1_purchases, x402_endpoints, settlements, ip_rate_limits, client_usage_daily, keyless_daily_usage RESTART IDENTITY CASCADE`);
  }
  beforeEach(async () => {
    calls.length = 0;
    pending.length = 0;
    const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
    setAfterResponseSchedulerForTest((task) => pending.push(task));
    await wipe();
  });
  after(async () => {
    await wipe();
    globalThis.fetch = realFetch;
  });

  const target = (path: string, ip: string, method = "GET") =>
    new NextRequest("https://vet402.com/short/x", { method, headers: { "x-real-ip": ip, "x-vet402-short-target": path } });
  const shortFind = async (path: string, ip: string) => (await import("@/app/short/find/route")).GET(target(path, ip));
  const shortTx = async (path: string, ip: string) => (await import("@/app/short/tx/route")).GET(target(path, ip));
  const findJson = async (q: string, ip: string) =>
    (await import("@/app/api/v1/find/route")).GET(new NextRequest(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`, { headers: { "x-real-ip": ip } }));
  const afterPay = async (body: object, ip: string) =>
    (await import("@/app/api/v1/after-pay/route")).POST(new NextRequest("https://vet402.com/api/v1/after-pay", { method: "POST", headers: { "x-real-ip": ip }, body: JSON.stringify(body) }));
  const buckets = async () => {
    const { db, sql } = await env();
    return Object.fromEntries(rowsOf(await db.execute(sql`SELECT * FROM ip_rate_limits`)).map((r) => [String(r.bucket_key), Number(r.count)]));
  };

  async function seedWeather() {
    const { db, sql } = await env();
    const { resourceId, endpointHash } = await import("@/lib/ids/canonical");
    for (let n = 1; n <= 5; n++) {
      const url = `https://w${n}.example/v1/weather`;
      const [ep] = rowsOf(await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, description, status, canonical_url, resource_id, endpoint_hash, last_seen_at)
        VALUES (${`w${n}.example/v1/weather`}, ${url}, 'cdp_bazaar', 'GET', ${BASE}, ${`0x${String(n).repeat(40)}`}, '10000', ${USDC}, 'Current weather for a city', 'active', ${url}, ${resourceId("GET", url)}, ${endpointHash(url)}, now())
        RETURNING id::text AS id`));
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, tx_hash, spent_units, amount_units)
        SELECT ${String(ep!.id)}::uuid, now() - (i || ' days')::interval, 'settled', ${BASE}, CASE WHEN i = 1 THEN 500 ELSE 200 END, i <> 1, '0x' || lpad(i::text || ${`e${n}`}, 64, 'a'), '10000', '10000'
        FROM generate_series(1, ${8 + n}) AS i`);
    }
  }

  test("find: 文字の答えは GET /api/v1/find の上位 3 件と同じ物。枠は同じ桶、数え方は rest:find のまま", async () => {
    await seedWeather();
    const { shortFindText } = await import("@/lib/short-url/find-answer");
    const ip = "198.51.100.61";
    const json = (await (await findJson("weather forecast", ip)).json()) as { alternatives: { url: string; last_delivered_at: string; last_paid_test_at: string }[] };
    const res = await shortFind("/find/weather-forecast", ip);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-robots-tag"), "noindex");
    const text = await res.text();
    assert.equal(text, shortFindText(json as never, "weather forecast", false));
    assert.equal(json.alternatives.length, 3);
    json.alternatives.forEach((a, i) => assert.ok(text.includes(`${i + 1}. GET ${a.url}\n`)));
    // 最後に届いた日は、最後に試した日（昨日は届いていない）とは別に読む。
    const a = json.alternatives[0]!;
    // 種は DB の now() からの相対日数。試験の Date.now() と比べない（30 日シフトで DB だけ遅れると落ちる）。
    const daysApart = Math.round((Date.parse(a.last_paid_test_at) - Date.parse(a.last_delivered_at)) / 86_400_000);
    assert.equal(daysApart, 1, "最後に試した日は、最後に届いた日より 1 日だけ新しい");
    assert.ok(text.includes(`Last delivered ${a.last_delivered_at.slice(0, 10)}`));
    assert.deepEqual(await buckets(), { [`find:${ip}`]: 2 });
    for (const t of pending.splice(0)) await t();
    const { db, sql } = await env();
    assert.deepEqual(rowsOf(await db.execute(sql`SELECT route, sum(count)::int AS n FROM client_usage_daily GROUP BY 1`)).map((r) => ({ ...r })), [{ route: "rest:find", n: 2 }]);
    assert.equal(rowsOf(await db.execute(sql`SELECT 1 FROM keyless_daily_usage`)).length, 0, "find は 1 日の枠に数えない（既存と同じ）");
    assert.equal(calls.length, 0);
  });

  test("find: 該当なしも JSON と同じ理由。毎分の枠を超えたら 429 と文字", async () => {
    const ip = "198.51.100.62";
    const { shortFindText } = await import("@/lib/short-url/find-answer");
    const json = await (await findJson("token holders", ip)).json();
    assert.equal(await (await shortFind("/find/token+holders", ip)).text(), shortFindText(json, "token holders", false));
    const { db, sql } = await env();
    await db.execute(sql`UPDATE ip_rate_limits SET count = 60`);
    const res = await shortFind("/find/weather", ip);
    assert.equal(res.status, 429);
    assert.match(await res.text(), /^NOT SEARCHED\. Seller searches are limited to 60 a minute per IP\./);
    assert.ok(Number(res.headers.get("retry-after")) >= 1);
  });

  const asText = async (json: unknown, network: string, transaction: string, how: "form" | "index" | null) =>
    (await import("@/lib/short-url/tx-answer")).shortTxText(json as never, { network, transaction }, how, false);
  const settle = async (chain: string, txHash: string, payer = PAYER) => {
    const { db, sql } = await env();
    await db.execute(sql`INSERT INTO settlements (chain, tx_hash, purchase_id, payer, payer_id, source, block_time) VALUES (${chain}, ${txHash}, ${`${chain}:${txHash}`}, ${payer}, ${`${chain}:${payer}`}, 'chain_index', now())`);
  };

  test("tx: 網つきは POST /api/v1/after-pay と同じ答え・同じ桶・同じ本数の RPC", async () => {
    const ip = "198.51.100.63";
    const json = (await (await afterPay({ network: BASE, transaction: TX }, ip)).json()) as { summary: { do: string }; as_of: string };
    assert.equal(json.summary.do, "do_not_pay_again");
    const viaPost = calls.splice(0).sort();
    const res = await shortTx(`/tx/eip155%3A8453/${TX}`, ip);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(text, await asText(json, BASE, TX, null));
    assert.match(text, /^MONEY MOVED\. DO NOT PAY AGAIN\. 0\.007 USDC moved on Base/);
    assert.deepEqual(calls.sort(), viaPost);
    assert.ok(viaPost.length > 0);
    assert.deepEqual(await buckets(), { [`after-pay:${ip}`]: 2 });
    assert.ok(res.headers.get("ratelimit-remaining"));
  });

  test("tx: 網が無い EVM は索引で決まれば読み、決まらなければ RPC を 1 本も使わず候補を返す", async () => {
    const ip = "198.51.100.64";
    const unknown = await shortTx(`/tx/${TX}`, ip);
    assert.equal(unknown.status, 200);
    assert.match(await unknown.text(), /^NOT READ\. .*paid on: base, arc, celo/);
    assert.equal(calls.length, 0, calls.join());
    await settle(BASE, TX);
    const known = await (await shortTx(`/tx/${TX.toUpperCase().replace("0X", "0x")}`, ip)).text();
    assert.match(known, /^MONEY MOVED\. DO NOT PAY AGAIN\. 0\.007 USDC moved on Base[^\n]*\nNetwork: Base, from vet402's index/);
    // 2 つの網に同じ hash があれば決めない。
    await settle("eip155:42220", TX);
    calls.length = 0;
    assert.match(await (await shortTx(`/tx/${TX}`, ip)).text(), /^NOT READ\. /);
    assert.equal(calls.length, 0);
    assert.deepEqual(await buckets(), { [`after-pay:${ip}`]: 3 });
    // 伏せている間の自社の購入（blind_until が先）は、網の手がかりも出さない。
    const { db, sql } = await env();
    await db.execute(sql`TRUNCATE settlements`);
    await settle(BASE, TX);
    const id = "00000000-0000-4000-8000-0000000012b1";
    await db.execute(sql`INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status) VALUES (${id}::uuid, 'blind', 'https://blind.example/', 'https://blind.example/', 'GET', 'active')`);
    await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, status, network, payer, tx_hash, attempted_at, blind_until) VALUES (${id}::uuid, 'settled', ${BASE}, ${PAYER}, ${TX}, now(), now() + interval '1 day')`);
    assert.match(await (await shortTx(`/tx/${TX}`, ip)).text(), /^NOT READ\. /);
  });

  test("tx: 読まない網・形の違う取引・上限", async () => {
    const ip = "198.51.100.65";
    const hedera = "0.0.1234@1700000000.000000001";
    const h = await shortTx(`/tx/${encodeURIComponent(hedera)}`, ip);
    assert.equal(await h.text(), await asText(await (await afterPay({ network: "hedera:mainnet", transaction: hedera }, ip)).json(), "hedera:mainnet", hedera, "form"));
    const wrong = await shortTx(`/tx/solana/${TX}`, ip);
    assert.equal(wrong.status, 400);
    assert.match(await wrong.text(), /^NOT READ\. Do not pay again on this answer\. .*On Solana it is a base58 signature/);
    const { db, sql } = await env();
    await db.execute(sql`UPDATE ip_rate_limits SET count = 20`);
    for (const p of [`/tx/base/${TX}`, `/tx/${TX}`]) {
      const res = await shortTx(p, ip);
      assert.equal(res.status, 429);
      assert.match(await res.text(), /limited to 20 a minute per IP\. Do not pay again while you wait\./);
    }
    assert.equal((await afterPay({ network: BASE, transaction: TX }, ip)).status, 429, "POST も同じ桶");
    assert.equal(calls.length, 0);
  });

  test("route を直に呼んでも、ヘッダが無い・種類が違う・壊れている時は 400 で枠も RPC も使わない", async () => {
    const find = await import("@/app/short/find/route");
    const tx = await import("@/app/short/tx/route");
    for (const p of ["", "/tx/base/x", "/pricing", `/tx/base/${TX}`]) assert.equal((await find.GET(target(p, "198.51.100.66"))).status, 400, p);
    for (const p of ["", "/find/weather", "/tx/bse/x"]) assert.equal((await tx.GET(target(p, "198.51.100.66"))).status, 400, p);
    // 打たれたままの URL は request.url に残る。そこは読まない。
    const res = await tx.GET(new NextRequest(`https://vet402.com/tx/base/${TX}?k=SEKRIT`, { headers: { "x-real-ip": "198.51.100.66" } }));
    assert.equal(res.status, 400);
    assert.ok(!(await res.text()).includes("SEKRIT"));
    assert.deepEqual(await buckets(), {});
    assert.equal(calls.length, 0);
    for (const r of [find, tx]) {
      assert.equal((await (r.POST as (q: NextRequest) => Response | Promise<Response>)(target("/find/weather", "198.51.100.66", "POST"))).status, 405);
      assert.equal(r.OPTIONS().headers.get("access-control-allow-origin"), "*");
    }
    const head = await find.HEAD(target("/find/token-holders", "198.51.100.66"));
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });

  test("枠の表が読めない時は 503 と文字。払い直さないと言い、RPC を使わない", async () => {
    const { db, sql } = await env();
    await db.execute(sql`ALTER TABLE ip_rate_limits RENAME TO ip_rate_limits_away`);
    try {
      const find = await shortFind("/find/weather", "198.51.100.67");
      assert.equal(find.status, 503);
      assert.match(await find.text(), /^NOT SEARCHED\. /);
      const tx = await shortTx(`/tx/base/${TX}`, "198.51.100.67");
      assert.equal(tx.status, 503);
      assert.match(await tx.text(), /do not pay again/i);
      for (const res of [find, tx]) assert.ok(Number(res.headers.get("retry-after")) >= 1);
      assert.equal(calls.length, 0);
    } finally {
      await db.execute(sql`ALTER TABLE ip_rate_limits_away RENAME TO ip_rate_limits`);
    }
  });

  test("索引は tx_hash の索引で引く（lower() で全部の行を読まない）。XRPL の大小の違いも当たる", async () => {
    const { db, sql } = await env();
    const { settlementByTx, txHashSpellings } = await import("@/lib/resolve/lookup");
    const XRPL = "CD".repeat(32);
    await settle("xrpl:0", XRPL, "rPayer");
    await settle(BASE, TX);
    assert.equal((await settlementByTx(XRPL.toLowerCase()))?.chain, "xrpl:0");
    assert.equal((await settlementByTx(TX))?.chain, BASE);
    assert.equal(await settlementByTx("5".repeat(88)), null);
    const plan = await db.transaction(async (t) => {
      await t.execute(sql`SET LOCAL enable_seqscan = off`);
      return JSON.stringify(rowsOf(await t.execute(sql`EXPLAIN SELECT chain FROM settlements WHERE tx_hash IN (${txHashSpellings(TX)})`)));
    });
    assert.match(plan, /settlements_tx_hash_idx/);
    const source = (await import("node:fs")).readFileSync("src/lib/resolve/lookup.ts", "utf8");
    assert.doesNotMatch(source, /WHERE[^`]*lower\(tx_hash\)/);
  });
}
