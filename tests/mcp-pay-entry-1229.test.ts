// 絞った入口 /mcp/pay（2026-12-29）: 道具は 3 つ、答えは structuredContent も短い形、判定・理由・次の一手と断り方は /mcp と同じ。
// Run: env -u DATABASE_URL npx tsx --test tests/mcp-pay-entry-1229.test.ts
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { pad } from "viem";
import { compactAnswer, COMPACT_FIELDS } from "@/lib/mcp/answer-text";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import { FULL_ENTRY, PAY_ENTRY } from "@/lib/mcp/entries";
import { toolsListChars } from "@/lib/mcp/entry-handler";
import { checkAfterPaymentOutput, checkSellerOutput, findSellersOutput } from "@/lib/mcp/schemas";
import { mcpToolList } from "@/lib/mcp/tool-list";
import { TOOL_NAMES, type McpDeps } from "@/lib/mcp/tools";
import { readPaymentProof } from "@/lib/payment-proof/handle";
import { MCP_TOOLS_LIST_FLAGS_OFF } from "./helpers/mcp-tools-list-flags-off";

const NAMES = [...MCP_TOOLS_LIST_FLAGS_OFF, "GATEWAY_PAY_PLAN_ENABLED", "MCP_ENABLED", "MCP_RATE_PER_MIN", "MCP_FIND_RATE_PER_MIN", "PROXY_HEADER_SOURCE", "DATABASE_URL"];
const saved = Object.fromEntries(NAMES.map((k) => [k, process.env[k]]));
before(() => {
  for (const k of NAMES) delete process.env[k];
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.GATEWAY_PAY_PLAN_ENABLED = "true";
});
after(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
afterEach(() => setMcpDepsForTest(null));

type Json = Record<string, unknown>;
type Entry = "/api/mcp" | "/api/mcp/pay";
const ENTRIES: Entry[] = ["/api/mcp", "/api/mcp/pay"];
const route = (e: Entry) => (e === "/api/mcp" ? import("@/app/api/mcp/route") : import("@/app/api/mcp/pay/route"));
let ip = 0;
const freshIp = () => `198.51.100.${(++ip % 250) + 1}`;

async function send(e: Entry, body: unknown, headers: Record<string, string> = {}) {
  const res = await (await route(e)).POST(
    new NextRequest(`http://localhost:3000${e}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "x-real-ip": freshIp(), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const names = [...res.headers.keys()].sort();
  return { status: res.status, headers: names, json: (text ? JSON.parse(line ? line.slice(5) : text) : null) as Json | null };
}
type Result = { content: { text: string }[]; structuredContent?: Json; isError?: boolean };
async function call(e: Entry, name: string, args: Json) {
  const r = await send(e, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const result = r.json?.result as Result | undefined;
  const text = result?.content[0]?.text ?? "";
  return { ...r, result, text: text.startsWith("{") ? (JSON.parse(text) as Json) : null };
}

const URL_A = "https://seller.example/v1/weather";
const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x1111111111111111111111111111111111111111";
const TERMS = { pay_to: PAYEE, asset: USDC, amount: "10000", decimals: 6, network: BASE, scheme: "exact", verified_at: "2026-12-20T00:00:00.000Z" };
const SENT = { network: BASE, pay_to: PAYEE, asset: USDC, amount: "10000" };
const TX = `0x${"ab".repeat(32)}`;
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/** unbought: 届いた購入が無く、目録の条件だけがある。
 *  elsewhere: 同じ URL の Solana の出品は BLOCK で、Base の掲載に届いた購入は Polygon で払った物。未購入の出品も 1 つある。 */
type Scene = { verdict?: "ALLOW" | "WARN" | "BLOCK"; known?: boolean; down?: boolean; elsewhere?: boolean; unbought?: boolean };
const SIBLING = "00000000-0000-4000-8000-000000000002";
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
function deps({ verdict = "ALLOW", known = true, down = false, elsewhere = false, unbought = false }: Scene = {}): McpDeps {
  const broken = async () => { throw new Error("db down"); };
  const code = { ALLOW: "l1_delivered", WARN: "l1_stale", BLOCK: "l1_settled_no_delivery" }[verdict];
  const listing = {
    url: URL_A, network: BASE, description: "Weather data", observatoryId: "00000000-0000-4000-8000-000000000001", resourceKey: "GET seller.example/v1/weather", method: "GET",
    priceAsset: USDC, priceAmount: "10000", delivered30d: 9, paidAttempts30d: 9, lastAttemptAt: "2026-12-20T00:00:00.000Z",
  };
  return {
    omitManualListOnCheck: true,
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: down ? broken : async () => ({ resource: known ? { ...(elsewhere ? { resource_id: "ab".repeat(32) } : {}), observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: URL_A, method: "GET" } : null, endpoints: [] }),
    decide: async (req: { observatoryId?: string }) => ({
      recommendation: req?.observatoryId === SIBLING ? "BLOCK" : verdict, reason_codes: [code],
      reasons: [{ code, text: `Reason text for ${code}.`, effect: { ALLOW: "none", WARN: "caps_at_warn", BLOCK: "sets_block" }[verdict], max_recommendation: verdict, evidence_status: "none", evidence: [] }],
      facts: { l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null }, l1: { n_attempts: 2, n_delivered: 2, n_settled: 2, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [PAYEE] },
      rules_version: "test", verified_terms: unbought ? null : { ...TERMS, purchase_id: "p1", protocol: "x402" },
      verified_pay_to_by_network: unbought ? [] : [{ network: BASE, pay_to: PAYEE, verified_at: TERMS.verified_at, purchase_id: "p1" }],
      scoredAt: "2026-12-28T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null,
    }),
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
    findAlternatives: down ? broken : async () => ({ fetchedAt: "2026-12-28T00:00:00.000Z", listings: known ? [listing] : [] }),
    findUntested: async () => (elsewhere ? [{ ...listing, url: "https://other.example/v1/weather", description: "Hourly weather forecast", observatoryId: SIBLING, resourceKey: "GET other.example/v1/weather" }] : []),
    ...(elsewhere
      ? {
          sameResourceListings: async () => [{ ref: { observatory_id: SIBLING, canonical_url: URL_A, method: "GET", catalog_status: "listed" }, network: SOLANA }],
          listingDetails: async (ids: readonly string[]) => new Map(ids.map((id) => [id, { declared: null, deliveredByNetwork: { "eip155:137": 9 }, lastDeliveredAt: null }])),
        }
      : {}),
    ...(unbought ? { listingDetails: async (ids: readonly string[]) => new Map(ids.map((id) => [id, { declared: null, deliveredByNetwork: {}, lastDeliveredAt: null, terms: { network: BASE, asset: USDC, amount: "10000", pay_to: PAYEE, raw_accepts: null } }])) } : {}),
    afterPay: () => ({
      now: () => new Date("2026-12-28T00:00:00.000Z"),
      proof: (input: never) =>
        readPaymentProof(input, {
          readers: {
            evm: () => ({
              getChainId: async () => 8453,
              getTransactionReceipt: async () => {
                if (down) throw new Error("rpc down");
                if (!known) throw Object.assign(new Error("missing"), { name: "TransactionReceiptNotFoundError" });
                return { status: "success", blockNumber: 1n, logs: [{ address: USDC, topics: [TOPIC, pad("0x2222222222222222222222222222222222222222", { size: 32 }), pad(PAYEE, { size: 32 })], data: `0x${(10_000n).toString(16).padStart(64, "0")}` }] };
              },
            }) as never,
          },
        }),
      listingsByUrl: async () => [], listingsByTx: async () => [], listingsByPayee: async () => [], pastPayees: async () => [], delivery: async () => null,
      lastDelivered: async () => null, paidAt: async () => ({ state: "read", value: "2026-12-26T00:08:22.000Z" }),
    }),
  } as unknown as McpDeps;
}

test("tools/list: 3 つだけ・8,000 字以下・中身は /mcp の同じ道具と同じ・/mcp は全部のまま", async () => {
  const list = async (e: Entry) => (await send(e, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })).json!.result as { tools: Json[] };
  const [full, pay] = [await list("/api/mcp"), await list("/api/mcp/pay")];
  assert.equal(full.tools.length, 14);
  assert.deepEqual(pay.tools.map((t) => t.name), [TOOL_NAMES.findSellers, TOOL_NAMES.checkSeller, TOOL_NAMES.checkAfterPayment]);
  assert.deepEqual([...PAY_ENTRY.tools!].sort(), pay.tools.map((t) => String(t.name)).sort());
  assert.deepEqual(mcpToolList(PAY_ENTRY).map((t) => t.name), pay.tools.map((t) => t.name));
  for (const t of pay.tools) {
    const { outputSchema: _a, ...mine } = t;
    const { outputSchema: _b, ...theirs } = full.tools.find((x) => x.name === t.name)!;
    void _a; void _b;
    assert.deepEqual(mine, theirs);
  }
  const size = JSON.stringify(pay).length;
  assert.ok(size <= 8000, String(size));
  // /docs/mcp に載せる数は、実物の字数。
  assert.deepEqual([await toolsListChars(FULL_ENTRY), await toolsListChars(PAY_ENTRY)], [JSON.stringify(full).length, size]);
});

test("instructions: この入口に無い道具の名前を出さず、上限と全部の側の場所を言う", async () => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
  const [full, pay] = [(await send("/api/mcp", init)).json!.result as Json, (await send("/api/mcp/pay", init)).json!.result as Json];
  const { instructions: said, ...rest } = pay;
  const { instructions: _full, ...fullRest } = full;
  assert.deepEqual(rest, fullRest);
  for (const t of mcpToolList()) if (!PAY_ENTRY.tools!.has(t.name)) assert.ok(!String(said).includes(t.name), t.name);
  // 買う前後の順番は /mcp と同じ文（先に払わずに 402 を取り、その条件を渡して確かめる）。
  const order = /The order: find_x402_sellers .*? is under your own limit\./.exec(String(_full))?.[0];
  assert.ok(order && String(said).includes(order), String(said));
  assert.match(String(said), /count toward the free calls.*in one count with https:\/\/vet402\.com\/mcp\./);
});

const SAFE = ["summary", "recommendation", "listing_recommendation", "reason_codes", "verified_terms", "canonical_url", "record_url", "as_of", "ignored_arguments", "ignored_note"];
const textsOf = (reasons: unknown) => (reasons as Json[]).map(({ code, text, effect }) => ({ code, text, effect }));

test("check_x402_seller: 判定・理由・次の一手が /mcp と同じで、答えは短い", async () => {
  const cases: [string, Scene, Json, string | null, string][] = [
    ["ALLOW で条件が合う", {}, { url: URL_A, ...SENT }, "ALLOW", "pay"],
    ["ALLOW で条件なし", {}, { url: URL_A }, "ALLOW", "compare_first"],
    ["受取先が違う", {}, { url: URL_A, ...SENT, pay_to: "0x2222222222222222222222222222222222222222" }, "WARN", "do_not_pay"],
    ["比べられない額", {}, { url: URL_A, ...SENT, amount: "0.01" }, "WARN", "ask_user"],
    ["効かなかった上限", {}, { url: URL_A, ...SENT, max_usd: 0.005 }, "ALLOW", "compare_first"],
    ["WARN", { verdict: "WARN" }, { url: URL_A, ...SENT }, "WARN", "compare_first"],
    ["BLOCK", { verdict: "BLOCK" }, { url: URL_A, ...SENT }, "BLOCK", "do_not_pay"],
    ["記録なし", { known: false }, { url: "https://nobody.example/x" }, null, "ask_user"],
  ];
  for (const [name, scene, args, verdict, act] of cases) {
    setMcpDepsForTest(deps(scene));
    const [full, pay] = [await call("/api/mcp", "check_x402_seller", args), await call("/api/mcp/pay", "check_x402_seller", args)];
    const [f, p] = [full.result!.structuredContent!, pay.result!.structuredContent!];
    assert.equal(p.recommendation, verdict, name);
    assert.equal((p.summary as Json).do, act, name);
    for (const k of SAFE) assert.deepEqual(p[k], f[k], `${name}: ${k}`);
    assert.deepEqual(textsOf(p.reasons), textsOf(f.reasons), `${name}: reasons`);
    if (verdict !== null) assert.ok((p.reasons as Json[]).length > 0, name);
    if (verdict === null) assert.equal(p.not_in_catalog, true, name);
    assert.deepEqual(pay.text, p, "text と structuredContent は同じ");
    assert.ok(JSON.stringify(p).length < JSON.stringify(f).length, name);
    assert.match(String(p.more), /^This is a short form\. .*GET https:\/\/vet402\.com\/api\/v1\/check\?url=/, name);
    assert.match(String(p.more), /does not compare the pay_to, asset and amount you sent: GET /, name);
    assert.doesNotMatch(JSON.stringify(p), /structuredContent/, name);
  }
});

test("check_x402_seller: 目録だけの条件（listed_terms）と、クエリの違いの note が付く答えも返す", async () => {
  const cases: [string, Scene, Json, string][] = [
    ["届いた購入が無い", { verdict: "WARN", unbought: true }, { url: URL_A, network: BASE }, "listed_terms"],
    ["クエリつきの URL", {}, { url: `${URL_A}?city=tokyo` }, "note"],
  ];
  for (const [name, scene, args, field] of cases) {
    setMcpDepsForTest(deps(scene));
    const [full, pay] = [await call("/api/mcp", "check_x402_seller", args), await call("/api/mcp/pay", "check_x402_seller", args)];
    assert.notEqual(pay.result?.isError, true, `${name}: ${JSON.stringify(pay.json)}`);
    const [f, p] = [full.result!.structuredContent!, pay.result!.structuredContent!];
    assert.ok(f[field], name);
    assert.deepEqual([p[field], p.recommendation, p.summary], [f[field], f.recommendation, f.summary], name);
  }
});

/** /mcp の text の短い形に足した欄。比べる相手は /mcp の structuredContent。 */
const ADDED: Record<string, (short: Json, full: Json) => void> = {
  find_x402_sellers: (short, full) => {
    for (const [list, keys] of [["sellers", ["delivered_by_network", "result_unseen_30d"]], ["untested", ["seller_description", "seller_description_untrusted"]]] as const) {
      const theirs = full[list] as Json[];
      (short[list] as Json[]).forEach((row, i) => {
        for (const k of keys) {
          assert.deepEqual(row[k], theirs[i]![k], `${list}[${i}].${k}`);
          delete row[k];
        }
      });
    }
  },
  check_after_payment: (short, full) => {
    const theirs = full.delivery as Json;
    const keys = ["status", "network", "paid_attempts_30d", "delivered_30d", "settled_not_delivered_30d", "record_url"];
    assert.deepEqual(short.delivery, Object.fromEntries(keys.map((k) => [k, theirs[k]])));
    delete short.delivery;
  },
};

test("find_x402_sellers と check_after_payment: 足した欄は /mcp の structuredContent と、残りは /mcp の text の短い形と同じ", async () => {
  const cases: [string, string, Scene, Json][] = [
    ["売り手あり", "find_x402_sellers", {}, { query: "weather" }],
    ["届いた網が違う・未購入もある", "find_x402_sellers", { elsewhere: true }, { query: "weather" }],
    ["売り手なし", "find_x402_sellers", { known: false }, { query: "weather" }],
    ["短い語", "find_x402_sellers", { known: false }, { query: "zz" }],
    ["払った", "check_after_payment", {}, { network: BASE, transaction: TX, url: URL_A }],
    ["まだ見つからない", "check_after_payment", { known: false }, { network: BASE, transaction: TX }],
  ];
  for (const [name, tool, scene, args] of cases) {
    setMcpDepsForTest(deps(scene));
    const [full, pay] = [await call("/api/mcp", tool, args), await call("/api/mcp/pay", tool, args)];
    assert.ok(pay.result?.structuredContent, `${name}: ${JSON.stringify(pay.json)}`);
    const { more, ...short } = pay.result.structuredContent;
    const { more: _more, ...text } = full.text!;
    void _more;
    assert.deepEqual(pay.text, pay.result.structuredContent, name);
    ADDED[tool]!(short, full.result!.structuredContent!);
    assert.deepEqual(short, text, name);
    assert.match(String(more), /^This is a short form\./, name);
    assert.doesNotMatch(JSON.stringify(pay.text), /structuredContent/, name);
  }
  setMcpDepsForTest(deps());
  assert.equal(((await call("/api/mcp/pay", "find_x402_sellers", { query: "weather" })).text!.sellers as Json[])[0]!.url, URL_A);
  assert.equal(((await call("/api/mcp/pay", "check_after_payment", { network: BASE, transaction: TX })).text!.summary as Json).do, "do_not_pay_again");
});

test("壊れた入力と DB の停止: 断りの status・ヘッダ・本文が /mcp と 1 字も違わない", async () => {
  const cases: [string, string, Scene, Json, number][] = [
    ["http の URL", "check_x402_seller", {}, { url: "http://seller.example/x" }, 200],
    ["URL なし", "check_x402_seller", {}, {}, 200],
    ["額が読めない", "check_x402_seller", {}, { url: URL_A, ...SENT, amount: "$1" }, 200],
    ["型が違う", "find_x402_sellers", {}, { query: { a: 1 } }, 200],
    ["取引なし", "check_after_payment", {}, { network: BASE }, 200],
    ["DB の停止（確認）", "check_x402_seller", { down: true }, { url: URL_A }, 503],
    ["DB の停止（検索）", "find_x402_sellers", { down: true }, { query: "weather" }, 503],
    ["チェーンを読めない", "check_after_payment", { down: true }, { network: BASE, transaction: TX }, 503],
  ];
  for (const [name, tool, scene, args, status] of cases) {
    setMcpDepsForTest(deps(scene));
    const [full, pay] = [await call("/api/mcp", tool, args), await call("/api/mcp/pay", tool, args)];
    assert.equal(pay.status, status, name);
    assert.deepEqual([pay.status, pay.headers, pay.json], [full.status, full.headers, full.json], name);
    if (status === 200) assert.ok(pay.result?.isError || pay.json?.error, name);
  }
});

test("短くする前に全部の欄を検査する: 形の壊れた答えは、短くして通さない", async () => {
  const broken = { ...deps(), decide: async () => ({ ...(await (deps().decide as unknown as () => Promise<Json>)()), rules_version: 7, spending_halted: "no" }) } as unknown as McpDeps;
  setMcpDepsForTest(broken);
  const said: string[] = [];
  for (const e of ENTRIES) {
    const r = (await send(e, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_x402_seller", arguments: { url: URL_A } } })).json!.result as Result;
    assert.equal(r.isError, true, e);
    assert.equal(r.structuredContent, undefined, e);
    assert.match(r.content[0]!.text, /Output validation error/, e);
    said.push(r.content[0]!.text);
  }
  assert.ok(said[0]!.split(", ").length > 1 && /rules_version: /.test(said[0]!), said[0]);
  assert.equal(said[1], said[0], "文は両方の入口で 1 字も違わない");
});

test("別の網の出品が BLOCK なら、ALLOW と WARN の答えでも same_resource_listings に残る", async () => {
  for (const verdict of ["ALLOW", "WARN"] as const) {
    setMcpDepsForTest(deps({ verdict, elsewhere: true }));
    const [full, pay] = [await call("/api/mcp", "check_x402_seller", { url: URL_A, ...SENT }), await call("/api/mcp/pay", "check_x402_seller", { url: URL_A, ...SENT })];
    const p = pay.result!.structuredContent!;
    assert.equal(p.recommendation, verdict);
    assert.deepEqual((p.same_resource_listings as Json[]).map((r) => [r.network, r.recommendation]), [[SOLANA, "BLOCK"]], verdict);
    assert.deepEqual(p.same_resource_listings, full.result!.structuredContent!.same_resource_listings);
  }
});

test("find: 届いた網が掲載の網と違う時は、届いた網が分かる", async () => {
  setMcpDepsForTest(deps({ elsewhere: true }));
  const row = ((await call("/api/mcp/pay", "find_x402_sellers", { query: "weather" })).text!.sellers as Json[])[0]!;
  assert.deepEqual([row.network, row.delivered_by_network, row.result_unseen_30d], [BASE, { "eip155:137": 9 }, 0]);
});

test("find: 未購入の出品は、何を売るかの説明と、売り手の文だという印を持つ", async () => {
  setMcpDepsForTest(deps({ elsewhere: true }));
  const row = ((await call("/api/mcp/pay", "find_x402_sellers", { query: "weather" })).text!.untested as Json[])[0]!;
  assert.equal(row.url, "https://other.example/v1/weather");
  assert.match(String(row.seller_description), /Hourly weather forecast/);
  assert.equal(row.seller_description_untrusted, true);
});

test("この入口に無い道具: 呼ばれず、在る場所を言う。つづりの誤りには、ここに在る名前を薦める", async () => {
  setMcpDepsForTest(deps());
  const said = async (name: string) => ((await call("/api/mcp/pay", name, { url: URL_A })).json!.error as { message: string }).message;
  assert.match(await said("request_payment_approval"), /Tool request_payment_approval not found at https:\/\/vet402\.com\/mcp\/pay\. It is at https:\/\/vet402\.com\/mcp\./);
  assert.match(await said("check_seller"), /Did you mean check_x402_seller\?/);
  assert.match(await said("safe_pay"), /Did you mean (find_x402_sellers|check_x402_seller|check_after_payment)\?|tools\/list has the names/);
});

test("initialize・ping・未知の method・通知・batch・大きすぎる本文・版の違いが /mcp と同じ", async () => {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const cases: [string, unknown, Record<string, string>, number | null][] = [
    ["ping", { jsonrpc: "2.0", id: 1, method: "ping" }, {}, 200],
    ["未知の method", { jsonrpc: "2.0", id: 1, method: "nope" }, {}, null],
    ["通知", { jsonrpc: "2.0", method: "notifications/initialized" }, {}, 202],
    ["セッションの印つき", { jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-session-id": "abc" }, 200],
    ["知らない版", { jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "1999-01-01" }, null],
    ["batch", [{ jsonrpc: "2.0", id: 1, method: "ping" }], {}, 400],
    ["JSON でない", "{", {}, null],
    ["64KB 超", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { x: "a".repeat(64 * 1024) } }), {}, 413],
    ["server/discover なし版の resources", { jsonrpc: "2.0", id: 1, method: "resources/list", params: { _meta: meta } }, {}, null],
  ];
  for (const [name, body, headers, status] of cases) {
    const [full, pay] = [await send("/api/mcp", body, headers), await send("/api/mcp/pay", body, headers)];
    assert.deepEqual(pay, full, name);
    if (status !== null) assert.equal(pay.status, status, name);
  }
});

test("GET・DELETE・OPTIONS・停止の旗が /mcp と同じ（405 の文の URL だけが自分の物）", async () => {
  const at = (e: Entry, headers: Record<string, string> = {}) => new NextRequest(`http://localhost:3000${e}`, { headers });
  const seen = async (r: Response) => [r.status, [...r.headers], (await r.text()).replace("https://vet402.com/mcp/pay", "https://vet402.com/mcp")];
  const [full, pay] = [await route("/api/mcp"), await route("/api/mcp/pay")];
  assert.deepEqual(await seen(await pay.GET(at("/api/mcp/pay"))), await seen(await full.GET(at("/api/mcp"))));
  assert.match(await (await pay.GET(at("/api/mcp/pay"))).text(), /JSON-RPC body to https:\/\/vet402\.com\/mcp\/pay\./);
  const html = await pay.GET(at("/api/mcp/pay", { accept: "text/html" }));
  assert.deepEqual([html.status, html.headers.get("location")], [303, "http://localhost:3000/docs/mcp"]);
  assert.deepEqual(await seen(await pay.OPTIONS()), await seen(await full.OPTIONS()));
  assert.deepEqual(await seen(await pay.DELETE()), await seen(await full.DELETE()));
  assert.deepEqual([pay.dynamic, pay.maxDuration], [full.dynamic, full.maxDuration]);
  process.env.MCP_ENABLED = "false";
  try {
    for (const e of ENTRIES) assert.deepEqual([(await send(e, { jsonrpc: "2.0", id: 1, method: "ping" })).status, (await (await route(e)).GET(at(e))).status], [503, 503], e);
  } finally {
    delete process.env.MCP_ENABLED;
  }
});

test("1 分の枠は両方の入口で 1 つ", async () => {
  process.env.MCP_RATE_PER_MIN = "2";
  try {
    const from = { "x-real-ip": "203.0.113.77" };
    const statuses: number[] = [];
    for (const e of ["/api/mcp", "/api/mcp/pay", "/api/mcp/pay", "/api/mcp"] as Entry[]) statuses.push((await send(e, { jsonrpc: "2.0", id: 1, method: "ping" }, from)).status);
    assert.deepEqual(statuses, [200, 200, 429, 429]);
  } finally {
    delete process.env.MCP_RATE_PER_MIN;
  }
});

test("COMPACT_FIELDS は、短い形に実際に出る欄とぴったり同じ", () => {
  const all = (shape: object, over: Json) => ({ ...Object.fromEntries(Object.keys(shape).map((k) => [k, [{ url: "u" }]])), ...over });
  const scenes: Record<string, Json[]> = {
    check_x402_seller: ["ALLOW", "WARN", null].flatMap((recommendation) =>
      ["pay", "ask_user"].map((act) => all(checkSellerOutput.shape, { recommendation, summary: { do: act }, next_action: { mcp_tool: "check_x402_seller" }, call_with: { method: "GET" } }))),
    check_after_payment: [all(checkAfterPaymentOutput.shape, {})],
    find_x402_sellers: [all(findSellersOutput.shape, {})],
  };
  assert.deepEqual(Object.keys(scenes).sort(), [...PAY_ENTRY.tools!].sort());
  for (const [tool, outs] of Object.entries(scenes)) {
    const seen = new Set(outs.flatMap((o) => Object.keys(compactAnswer(tool, o, {}))));
    assert.deepEqual([...seen].sort(), [...COMPACT_FIELDS[tool]!].sort(), tool);
  }
});

test("次の一手が、この入口に無い道具を指す時は出さない", () => {
  const out = (mcp_tool: string) => compactAnswer("check_x402_seller", { summary: { do: "pay", next: "n" }, recommendation: "ALLOW", reasons: [], next_action: { mcp_tool } });
  assert.equal("next_action" in out("safe_pay_plan"), false);
  assert.deepEqual(out("find_x402_sellers").next_action, { mcp_tool: "find_x402_sellers" });
});
