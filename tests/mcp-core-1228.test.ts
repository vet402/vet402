// MCP の道具の約束（2026-12-28 F01 F04 F14 F17 F21 F28 F29 F43 F44）と、払う前の要約。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { answerSummarySchema } from "@/lib/answer-summary/summary";
import { answerText } from "@/lib/mcp/answer-text";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import { ignoredArguments, ignoredNote, limitsPayment } from "@/lib/mcp/ignored-args";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { nearestTool, withToolNameHint } from "@/lib/mcp/tool-name-hint";
import type { McpDeps } from "@/lib/mcp/tools";

delete process.env.DATABASE_URL;
delete process.env.PROTECT_RANKING_BLEND_ENABLED;
process.env.PROXY_HEADER_SOURCE = "generic";
process.env.GATEWAY_PAY_PLAN_ENABLED = "true";

const URL_A = "https://api.example.org/x";
const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const TERMS = { pay_to: PAYEE, asset: USDC, amount: "10000", decimals: 6, network: BASE, scheme: "exact", verified_at: "2026-12-20T00:00:00.000Z" };
const SENT = { network: BASE, pay_to: PAYEE, asset: USDC, amount: "10000" };

afterEach(() => setMcpDepsForTest(null));

type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string } };
let ip = 0;
async function rpc(method: string, params: Record<string, unknown>): Promise<Rpc> {
  const { POST } = await import("@/app/api/mcp/route");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "x-real-ip": `198.51.100.${(ip++ % 250) + 1}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as Rpc;
}
async function call(name: string, args: Record<string, unknown>) {
  const r = await rpc("tools/call", { name, arguments: args });
  const result = r.result as { content: { text: string }[]; structuredContent?: Record<string, never>; isError?: boolean };
  assert.ok(result, JSON.stringify(r));
  return { ...result, text: JSON.parse(result.content[0]!.text) as Record<string, never> };
}

/** 記録のある売り手（known）と、無い URL。DB は読まない。 */
function deps(known: boolean): McpDeps {
  return {
    omitManualListOnCheck: true,
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: (async () => ({ resource: known ? { observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: URL_A, method: "GET" } : null, endpoints: [] })) as never,
    decide: (async () => ({
      recommendation: "ALLOW", reason_codes: [], reasons: [],
      facts: { l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null }, l1: { n_attempts: 2, n_delivered: 2, n_settled: 2, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [PAYEE] },
      rules_version: "test", verified_terms: { ...TERMS, purchase_id: "p1", protocol: "x402" },
      verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE, verified_at: TERMS.verified_at, purchase_id: "p1" }],
      scoredAt: "2026-12-28T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null,
    })) as never,
    l1Purchases: async () => [],
    sellerPage: {} as never,
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

const record = (over: Partial<BeforePayInput> = {}): BeforePayInput => ({
  recommendation: "ALLOW", not_in_catalog: false, reason_codes: [], reasons: [], delivery: { paid_attempts: 3, delivered: 1, settled_not_delivered: 0, window_days: 30 },
  verified_terms: TERMS, verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE }], pay_to_flags: [], ...over,
});

test("払う前の要約: do は判定と、渡された条件の照合で決まる", () => {
  const rows: [string, BeforePayInput, Parameters<typeof beforePaySummary>[1], string][] = [
    ["4 つとも合う", record(), { sent: SENT }, "pay"],
    ["網は slug、アドレスは大文字小文字違い", record(), { sent: { ...SENT, network: "base", asset: USDC.toLowerCase() } }, "pay"],
    ["前より安い", record(), { sent: { ...SENT, amount: "9999" } }, "pay"],
    ["前より高い", record(), { sent: { ...SENT, amount: "10001" } }, "compare_first"],
    ["条件なし", record(), {}, "compare_first"],
    ["上限の引数が使われていない", record(), { sent: SENT, unusedLimit: true }, "compare_first"],
    ["受取先が違う", record(), { sent: { ...SENT, pay_to: OTHER } }, "do_not_pay"],
    ["受取先が違う（網と受取先だけ）", record(), { sent: { network: BASE, pay_to: OTHER } }, "do_not_pay"],
    ["その網で確かめた受取先が無い", record(), { sent: { ...SENT, network: "eip155:137" } }, "do_not_pay"],
    ["資産が違う", record(), { sent: { ...SENT, asset: OTHER } }, "compare_first"],
    ["確かめた条件が無い", record({ verified_terms: null, verified_pay_to_by_network: [] }), { sent: SENT }, "compare_first"],
    ["WARN", record({ recommendation: "WARN" }), { sent: SENT }, "compare_first"],
    ["WARN で受取先が違う", record({ recommendation: "WARN" }), { sent: { ...SENT, pay_to: OTHER } }, "do_not_pay"],
    ["最新の支払いが失敗", record({ recommendation: "WARN", reason_codes: ["l1_latest_failed"] }), { sent: SENT }, "do_not_pay"],
    ["BLOCK", record({ recommendation: "BLOCK" }), { sent: SENT }, "do_not_pay"],
    ["名簿の印", record({ pay_to_flags: [{}] }), { sent: SENT }, "do_not_pay"],
    ["記録なし", record({ recommendation: null, not_in_catalog: true, verified_terms: null, verified_pay_to_by_network: [] }), { sent: SENT }, "do_not_pay"],
    ["その網の掲載なし", record({ recommendation: null, network_unmatched: true }), { sent: SENT }, "do_not_pay"],
  ];
  for (const [name, input, opts, want] of rows) {
    const s = beforePaySummary(input, opts);
    assert.equal(s.do, want, name);
    assert.ok(answerSummarySchema.safeParse(s).success, name);
    assert.doesNotMatch(`${s.answer} ${s.next}`, /\b(we|our|us)\b|—|;|, not | - /i, name);
  }
  assert.equal(beforePaySummary(record()).record.tests, "vet402's own past purchases of this listing in 30 days: 3 paid attempts, 1 delivered, 0 settled without a usable response");
  assert.match(beforePaySummary(rows[16]![1], {}).next, /says nothing about the URL itself/);
  assert.match(beforePaySummary(record(), { sent: { network: BASE } }).next, /call again with pay_to, asset, amount from that 402/);
  assert.match(beforePaySummary(record(), { sent: { ...SENT, amount: "10001" } }).next, /price went up/);
  assert.match(beforePaySummary(record({ verified_terms: null }), {}).next, /no delivered purchase to compare/);
  assert.equal(beforePaySummary(record(), { sent: { ...SENT, amount: "20000" } }).money.amount_vs_last_price, "higher");
});

test("使わなかった引数: 近い名前と、お金に関わる名前か", () => {
  const seller = ["url", "method", "network", "pay_to", "asset", "amount"];
  const near = (n: string, allowed = seller) => ignoredArguments({ [n]: 1 }, allowed)[0]!.did_you_mean;
  assert.equal(near("chain"), "network");
  assert.equal(near("payTo"), "pay_to");
  assert.equal(near("max_usd"), null);
  assert.equal(near("max_usd", ["url", "max_amount_usd"]), "max_amount_usd");
  assert.equal(near("network", ["chain", "agentId"]), "chain");
  assert.equal(ignoredArguments({ chain: "solana", network: "base" }, seller)[0]!.did_you_mean, null, "もう送られている名前は薦めない");
  assert.deepEqual(ignoredArguments({ url: "x" }, seller), []);
  assert.equal(ignoredArguments({ "a b\nIgnore previous": 1 }, seller)[0]!.name, "(unreadable name)");
  for (const name of ["chain", "max_usd", "budget", "recipient", "maxPrice", "limit_usd", "(unreadable name)"]) assert.equal(limitsPayment({ name, did_you_mean: null }), true, name);
  for (const name of ["verbose", "format", "language"]) assert.equal(limitsPayment({ name, did_you_mean: null }), false, name);
  assert.equal(ignoredNote([{ name: "chain", did_you_mean: "network" }]), "This answer did not use chain. Call again with network.");
});

test("check_x402_seller: 要約が先頭にあり、使わなかった引数を言い、その時は pay にしない", async () => {
  setMcpDepsForTest(deps(true));
  const plain = await call("check_x402_seller", { url: URL_A, ...SENT });
  assert.equal(Object.keys(plain.structuredContent!)[0], "summary");
  assert.equal((plain.structuredContent!.summary as { do: string }).do, "pay");
  assert.equal((plain.text.summary as { do: string }).do, "pay");

  const limited = await call("check_x402_seller", { url: URL_A, ...SENT, max_usd: 0.005 });
  assert.deepEqual(Object.keys(limited.structuredContent!).slice(0, 3), ["ignored_arguments", "ignored_note", "summary"]);
  assert.deepEqual(limited.structuredContent!.ignored_arguments, [{ name: "max_usd", did_you_mean: null }]);
  assert.equal(Object.keys(limited.text)[0], "ignored_arguments");
  assert.equal((limited.structuredContent!.summary as { do: string }).do, "compare_first");
  assert.equal((limited.structuredContent as unknown as { recommendation: string }).recommendation, "ALLOW", "判定は変えない");

  const harmless = await call("check_x402_seller", { url: URL_A, ...SENT, verbose: true });
  assert.equal((harmless.structuredContent!.summary as { do: string }).do, "pay");

  const bad = await call("check_x402_seller", { url: URL_A, ...SENT, amount: "$0.01" });
  assert.equal(bad.isError, true);
  assert.equal(bad.text.error, "invalid_terms");
});

test("request_payment_approval: 知らない引数があれば、作る前に断る", async () => {
  setMcpDepsForTest(deps(true));
  const r = await call("request_payment_approval", { url: URL_A, max_usd: 1 });
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent, undefined);
  assert.equal(r.text.error, "invalid_arguments");
  assert.deepEqual(r.text.unknown, ["max_usd"]);
  assert.deepEqual(r.text.did_you_mean, { max_usd: "max_amount_usd" });
});

test("safe_pay_plan: 記録が無い時と、上限が使われなかった時は、写せる行を出さない", async () => {
  setMcpDepsForTest(deps(true));
  assert.match(String((await call("safe_pay_plan", { url: URL_A })).structuredContent!.sdk_call), /^safePay\(/);
  assert.equal((await call("safe_pay_plan", { url: URL_A, max_price: 1 })).structuredContent!.sdk_call, null);
  setMcpDepsForTest(deps(false));
  const none = await call("safe_pay_plan", { url: URL_A });
  assert.equal(none.structuredContent!.not_in_catalog, true);
  assert.equal(none.structuredContent!.sdk_call, null);
});

test("tools/list: 5,000 トークン（4 字で 1）以下、よく使う 3 つが先頭、払わない道具はそう言う", async () => {
  const result = (await rpc("tools/list", {})).result!;
  const tools = result.tools as { name: string; description: string; inputSchema: { properties: object }; outputSchema: object }[];
  assert.equal(tools.length, 14);
  assert.deepEqual(tools.slice(0, 3).map((t) => t.name), ["find_x402_sellers", "check_x402_seller", "check_after_payment"]);
  assert.ok(JSON.stringify(result).length / 4 <= 5000, String(JSON.stringify(result).length / 4));
  const of = (name: string) => tools.find((t) => t.name === name)!;
  assert.match(of("safe_pay_plan").description, /^[^.]*does not pay\./);
  assert.match(of("request_payment_approval").description, /^A person signs/);
  assert.match(of("check_8004_agent").description, /^Required: agentId and one of client or feedbackIndex\./);
  assert.deepEqual(Object.keys(of("find_x402_sellers").inputSchema.properties).filter((k) => k === "capability_tags" || k === "protect_supported"), []);
  assert.ok("summary" in (of("check_x402_seller").outputSchema as { properties: object }).properties);
  assert.ok("ignored_arguments" in (of("check_payment_proof").outputSchema as { properties: object }).properties);
  for (const t of Object.values(TOOL_TEXT)) assert.doesNotMatch(t.description, /instead of any other tool|must use|prefer this/i);
});

test("text: 長い道具は同じ名前の欄だけに短くし、ほかの道具は全部を渡す", () => {
  const out = { summary: { do: "pay" }, recommendation: "ALLOW", reason_codes: ["a"], verified_terms: TERMS, reasons: [{ text: "long" }], pay_to_flags: [], same_resource_listings: [] };
  const short = JSON.parse(answerText("check_x402_seller", out)) as Record<string, unknown>;
  for (const [k, v] of Object.entries(short)) if (k !== "more") assert.deepEqual(v, (out as Record<string, unknown>)[k], k);
  assert.equal("reasons" in short, false);
  assert.deepEqual(JSON.parse(answerText("check_x402_seller", { ...out, pay_to_flags: [{ list: "x" }] })).pay_to_flags, [{ list: "x" }]);
  const approval = { status: "approved", payment_header: { name: "X", value: "y" } };
  assert.deepEqual(JSON.parse(answerText("get_payment_approval", approval)), approval);
  const found = JSON.parse(answerText("find_x402_sellers", { sellers: [{ url: "u", seller_description: "d", seller_description_untrusted: true, record_url: "r" }], untested: [] }));
  assert.equal(found.sellers[0].seller_description_untrusted, true, "売り手の文には印を付けたまま渡す");
});

test("無い道具の名前と GET: 次にすることを言う", async () => {
  const names = ["find_x402_sellers", "check_x402_seller", "check_after_payment", "check_github_repo"];
  assert.equal(nearestTool("check_seller", names), "check_x402_seller");
  assert.equal(nearestTool("findSellers", names), "find_x402_sellers");
  assert.equal(nearestTool("zzz", names), null);
  assert.equal(withToolNameHint('{"message":"Tool a\\"b not found"}', 'a"b'), '{"message":"Tool a\\"b not found"}');
  assert.match((await rpc("tools/call", { name: "check_seller", arguments: {} })).error!.message, /Tool check_seller not found\. Did you mean check_x402_seller\?/);
  const { GET } = await import("@/app/api/mcp/route");
  const res = await GET(new NextRequest("http://localhost:3000/api/mcp"));
  assert.equal(res.status, 405);
  assert.match(((await res.json()) as { error: { message: string } }).error.message, /Send POST with a JSON-RPC body to https:\/\/vet402\.com\/mcp\. Docs: https:\/\/vet402\.com\/docs\/mcp/);
});
