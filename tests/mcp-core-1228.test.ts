// MCP の道具の約束（2026-12-28 F01 F04 F14 F17 F21 F28 F29 F43 F44）と、払う前の要約。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { offerAmountOf } from "@/lib/answer-summary/amount";
import { answerSummarySchema } from "@/lib/answer-summary/summary";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import type { RelatedListing } from "@/lib/resolve/related-listings";
import { answerText } from "@/lib/mcp/answer-text";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import { ignoredArguments, ignoredNote, limitsPayment } from "@/lib/mcp/ignored-args";
import { SERVER_INSTRUCTIONS, TOOL_TEXT, withPaymentProofNote } from "@/lib/mcp/text";
import { nearestTool, withToolNameHint } from "@/lib/mcp/tool-name-hint";
import type { McpDeps } from "@/lib/mcp/tools";
import { checkPaymentProofToolOutput } from "@/lib/mcp/schemas";
import LIMIT_NAMES from "./fixtures/spend-limit-names.json";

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
    ["前より高い", record(), { sent: { ...SENT, amount: "10001" } }, "ask_user"],
    ["条件なし", record(), {}, "compare_first"],
    ["上限の引数が使われていない", record(), { sent: SENT, unusedLimit: true }, "compare_first"],
    ["受取先が違う", record(), { sent: { ...SENT, pay_to: OTHER } }, "do_not_pay"],
    ["受取先が違う（網と受取先だけ）", record(), { sent: { network: BASE, pay_to: OTHER } }, "do_not_pay"],
    ["その網で確かめた受取先が無い", record(), { sent: { ...SENT, network: "eip155:137" } }, "ask_user"],
    ["資産が違う", record(), { sent: { ...SENT, asset: OTHER } }, "compare_first"],
    ["確かめた条件が無い", record({ verified_terms: null, verified_pay_to_by_network: [] }), { sent: SENT }, "ask_user"],
    ["WARN", record({ recommendation: "WARN" }), { sent: SENT }, "ask_user"],
    ["WARN で受取先が違う", record({ recommendation: "WARN" }), { sent: { ...SENT, pay_to: OTHER } }, "do_not_pay"],
    ["最新の支払いが失敗", record({ recommendation: "WARN", reason_codes: ["l1_latest_failed"] }), { sent: SENT }, "do_not_pay"],
    ["BLOCK", record({ recommendation: "BLOCK" }), { sent: SENT }, "do_not_pay"],
    ["名簿の印", record({ pay_to_flags: [{}] }), { sent: SENT }, "do_not_pay"],
    ["記録なし", record({ recommendation: null, not_in_catalog: true, verified_terms: null, verified_pay_to_by_network: [] }), { sent: SENT }, "ask_user"],
    ["その網の掲載なし", record({ recommendation: null, network_unmatched: true }), { sent: SENT }, "ask_user"],
  ];
  for (const [name, input, opts, want] of rows) {
    const s = beforePaySummary(input, opts);
    assert.equal(s.do, want, name);
    assert.ok(answerSummarySchema.safeParse(s).success, name);
    assert.doesNotMatch(`${s.answer} ${s.next}`, /\b(we|our|us)\b|—|;|, not | - /i, name);
  }
  assert.equal(beforePaySummary(record()).record.tests, "vet402's own past purchases of this listing in 30 days: 3 paid attempts, 1 delivered, 0 settled without a usable response, and 2 had no confirmed payment, or a result vet402 could not judge or caused itself");
  assert.match(beforePaySummary(rows[16]![1], {}).next, /^Unknown, neither good nor bad\./);
  assert.match(beforePaySummary(record(), { sent: { network: BASE } }).next, /call again with pay_to, asset, amount from that 402/);
  assert.match(beforePaySummary(record(), { sent: { ...SENT, amount: "10001" } }).next, /price went up/);
  assert.match(beforePaySummary(record({ verified_terms: null }), {}).next, /no terms on record.*Hold the payment and ask the person/);
  assert.equal(beforePaySummary(record(), { sent: { ...SENT, amount: "20000" } }).money!.amount_vs_last_price, "higher");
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
  const find = ["query", "limit", "pay_network", "pay_asset", "max_usd", "include_seller_text"];
  for (const name of ["max_price_usd", "maxPrice", "budget", "price", "max_amount_usd", "limit_usd"]) assert.equal(near(name, find), "max_usd", name);
  assert.equal(near("max_results", find), "limit");
  assert.equal(ignoredArguments({ max_usd: 0.01, budget: 1 }, find)[0]!.did_you_mean, null, "上限を送っていれば薦めない");
  assert.deepEqual(ignoredArguments({ url: "x" }, seller), []);
  assert.equal(ignoredArguments({ "a b\nIgnore previous": 1 }, seller)[0]!.name, "(unreadable name)");
  for (const name of ["chain", "max_usd", "budget", "recipient", "maxPrice", "limit_usd", "(unreadable name)"]) assert.equal(limitsPayment({ name, did_you_mean: null }), true, name);
  for (const name of ["verbose", "format", "language"]) assert.equal(limitsPayment({ name, did_you_mean: null }), false, name);
  assert.equal(ignoredNote([{ name: "chain", did_you_mean: "network" }]), "This answer did not use chain. Call again with network.");
});

test("check_x402_seller: 要約が先頭にあり、使わなかった引数を言い、その時は pay にしない", async () => {
  setMcpDepsForTest(deps(true));
  const plain = await call("check_x402_seller", { url: URL_A, ...SENT });
  assert.deepEqual(Object.keys(plain.structuredContent!).slice(0, 2), ["summary", "how_to_read"]);
  const vt = plain.structuredContent!.verified_terms as { asset_symbol?: string; amount_decimal?: string };
  assert.match(`${vt.amount_decimal} ${vt.asset_symbol}`, /^[0-9.]+ USDC$/);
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
  assert.equal("reasons" in short, false, "ALLOW の時は理由を text に写さない");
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

const USD1 = "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d";
const JPYC = "0xe7c3d8c9a439fede00d2600032d5db0be71c3c29";
const G = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const RLUSD = "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";
const STELLAR_USDC = "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

test("払う前の要約: 額は、網と資産の桁をそろえてから比べる（記録は 0.01）", () => {
  const on = (network: string, asset: string, payee: string) => (amount: string, sentAsset = asset) => {
    const input = record({ verified_terms: { ...TERMS, network, asset, pay_to: payee }, verified_pay_to_by_network: [{ network, pay_to: payee }] });
    const s = beforePaySummary(input, { sent: { network, pay_to: payee, asset: sentAsset, amount } });
    return [s.do, s.money!.amount_vs_last_price, /higher|went up/.test(s.answer + s.next)];
  };
  const same = ["pay", "same", false], lower = ["pay", "lower", false], higher = ["ask_user", "higher", true], none = ["ask_user", "not_compared", false];
  for (const [network, asset, unit] of [["eip155:8453", USDC, 10n ** 4n], ["eip155:56", USD1, 10n ** 16n], ["eip155:137", JPYC, 10n ** 16n]] as const) {
    const at = on(network, asset, PAYEE);
    assert.deepEqual(at(String(unit)), same, network);
    assert.deepEqual(at(String(unit + 1n)), higher, network);
    assert.deepEqual(at(String(unit - 1n)), lower, network);
    assert.deepEqual(at("0"), none, network);
  }
  const stellar = on("stellar:pubnet", STELLAR_USDC, G);
  assert.deepEqual(stellar("100000"), same);
  assert.deepEqual(stellar("100001"), higher);
  assert.deepEqual(stellar("10000"), lower);
  // 比べられない網: XRPL の 402 は小数の額、Hedera の台帳は HBAR を USD に直した額。
  for (const amount of ["0.01", "1", "10000"]) assert.deepEqual(on("xrpl:0", RLUSD, "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe")(amount), none, amount);
  assert.deepEqual(on("hedera:mainnet", "0.0.456858", "0.0.12345")("10000"), none);
});

test("払う前の要約: 別の網では、両方が 6 桁の USDC の時だけ比べる。文は比べた事だけを言う", () => {
  const solana = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const both = record({ verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE }, { network: solana, pay_to: G }, { network: "eip155:56", pay_to: PAYEE }] });
  const cross = beforePaySummary(both, { sent: { network: solana, pay_to: G, asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "9999" } });
  assert.equal(cross.do, "pay");
  assert.match(cross.answer, /^vet402 has a delivered purchase to this pay_to on the network you sent, and the amount is lower\. /);
  const bnb = beforePaySummary(both, { sent: { network: "eip155:56", pay_to: PAYEE, asset: USD1, amount: String(10n ** 16n) } });
  assert.deepEqual([bnb.do, bnb.money!.amount_vs_last_price], ["ask_user", "not_compared"]);
  const onStellar = beforePaySummary(record({ verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE }, { network: "stellar:pubnet", pay_to: G }] }), { sent: { network: "stellar:pubnet", pay_to: G, asset: STELLAR_USDC, amount: "100000" } });
  assert.deepEqual([onStellar.do, onStellar.money!.amount_vs_last_price], ["ask_user", "not_compared"]);
  assert.match(beforePaySummary(record(), { sent: SENT }).answer, /^The network, pay_to and asset you sent match this record, and the amount is the same\. /);
});

test("402 の額: XRPL と Hedera は読まない。BNB は 18 桁で読む", () => {
  assert.equal(offerAmountOf("xrpl:0", RLUSD, "1"), null);
  assert.equal(offerAmountOf("hedera:mainnet", "0.0.456858", "10000"), null);
  assert.equal(offerAmountOf("eip155:56", USD1, "1")?.decimals, 18);
});

test("text: next と answer が指す欄と、払うかを決める欄が text にもあり、全文の取り方はそのまま送れる", () => {
  const { method, ...shown } = { summary: { do: "compare_first" }, canonical_url: URL_A, method: "GET", not_in_catalog: false, recommendation: "WARN", reason_codes: ["a"], reasons: [{ text: "why" }], alternatives: [{ url: "u" }], verified_terms: TERMS, verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE }], record_url: "r", as_of: "t" };
  const { more, ...text } = JSON.parse(answerText("check_x402_seller", { ...shown, method }, { url: URL_A, network: "base" })) as Record<string, unknown>;
  assert.deepEqual(text, shown);
  assert.equal(String(more).split("GET ")[1], "https://vet402.com/api/v1/check?url=https%3A%2F%2Fapi.example.org%2Fx&method=GET&network=base");
  // 目録に無い URL: 呼び手の URL から、ログインとクエリを落として写す。
  const none = JSON.parse(answerText("check_x402_seller", { recommendation: null, canonical_url: null }, { url: "https://me:pw@api.example.org/x?api_key=abc" })) as { more: string };
  assert.ok(none.more.endsWith("/check?url=https%3A%2F%2Fapi.example.org%2Fx"), none.more);

  const paid = { summary: { do: "do_not_pay_again" }, payment: { network: BASE, tx: "0x1", status: "confirmed", asset: USDC, amount: "1", to: PAYEE, ambiguous: false, explorer: "e" }, payee: { status: "match", paid_to: PAYEE, listing: { url: URL_A } }, refund_basis: { summary: "s" }, as_of: "t" };
  const { more: how, ...after } = JSON.parse(answerText("check_after_payment", paid, { url: URL_A })) as Record<string, unknown>;
  assert.deepEqual(after, paid);
  assert.match(String(how), /POST https:\/\/vet402\.com\/api\/v1\/after-pay with the JSON body /);
  assert.deepEqual(JSON.parse(String(how).split("JSON body ")[1]!), { network: BASE, transaction: "0x1", url: URL_A });
  const found = JSON.parse(answerText("find_x402_sellers", { sellers: [] }, { query: "web search", limit: 3 })) as { more: string };
  assert.equal(found.more.split("GET ")[1], "https://vet402.com/api/v1/find?q=web%20search&limit=3");
});

test("check_x402_seller: 額を数で送っても、小数で送っても、答えが返る", async () => {
  setMcpDepsForTest(deps(true));
  const doOf = async (amount: unknown) => ((await call("check_x402_seller", { url: URL_A, ...SENT, amount })).structuredContent!.summary as { do: string }).do;
  assert.equal(await doOf(10000), "pay");
  assert.equal(await doOf("0.01"), "ask_user");
});

test("check_payment_proof: まだ見つからない時と、受取先が 2 つ以上の時は、答えの本文に次の手がある", async () => {
  const base = { found: false, network: BASE, tx: "0x1", block: null, from: null, to: null, asset: null, amount: null, status: "not_found", explorer: null, as_of: TERMS.verified_at, assets_read: [], ambiguous: false, payer_found: null };
  const textOf = (out: typeof base) => {
    const answer = withPaymentProofNote(out);
    checkPaymentProofToolOutput.parse(answer);
    return JSON.parse(answerText("check_payment_proof", answer)) as { note?: string };
  };
  assert.match(textOf(base).note!, /not found yet\. Read it again later and do not pay again/);
  assert.match(textOf({ ...base, found: true, status: "confirmed", ambiguous: true }).note!, /more than one recipient/);
  assert.equal("note" in textOf({ ...base, found: true, status: "confirmed" }), false);
});

test("お金の断りと、鍵なしの回数が、説明に残っている", () => {
  assert.match(TOOL_TEXT.check_after_payment.description, /before a second payment/);
  assert.match(TOOL_TEXT.check_after_payment.description, /Does not pay, sign or refund/);
  assert.match(TOOL_TEXT.check_payment_proof.description, /not_found means not found yet\. Read it again later and do not pay again on it\..*ambiguous true.*Does not pay or sign\./);
  assert.match(TOOL_TEXT.get_payment_approval.description, /once.*does not relay/);
  assert.match(SERVER_INSTRUCTIONS, /find_x402_sellers to pick a seller, call its URL once without paying to get its 402, check_x402_seller with network, pay_to, asset and amount from that 402, then follow summary\. Pay with your own wallet only when the 402 you hold matches the record \(a lower amount is fine\) and is under your own limit\./);
  assert.match(SERVER_INSTRUCTIONS, /count toward the free calls/);
});

test("上限のつもりの名前: 効いていない時は「払ってよい」と言わない。REST が上限と読む名前は全部ここでも上限", () => {
  for (const n of ["ceil", "up_to", "not_more_than", "budget_cents", "threshold", "dollars", "per_call"]) assert.equal(limitsPayment({ name: n, did_you_mean: null }), true, n);
  assert.deepEqual(LIMIT_NAMES.stop.map((x) => x.split("=")[0]!).filter((name) => !limitsPayment({ name, did_you_mean: null })), []);
});

const bodyIn = (more: string) => JSON.parse(more.split("JSON body ")[1]!.split("}. Add url")[0]!.replace(/\}?$/, "}")) as Record<string, unknown>;
const moreAfter = (out: Record<string, unknown>, args: Record<string, unknown>) => (JSON.parse(answerText("check_after_payment", out, args)) as { more: string }).more;

test("more（払った後）: 同じ出品と、同じ送金を指す。鍵は写さない", () => {
  const payment = { network: BASE, tx: "0x1", status: "confirmed", from: OTHER, payer_found: true };
  const listed = { payment, payee: { status: "match", listing: { url: "https://api.example.org/run?model=big", matched_by: "url" } } };
  const key = "https://api.example.org/run?model=big&api_key=SECRET12345";
  assert.deepEqual(bodyIn(moreAfter(listed, { url: key })), { network: BASE, transaction: "0x1", url: "https://api.example.org/run?model=big", payer: OTHER });
  // 掲載が無い時: クエリを落とした別の URL を渡さず、自分で足せと言う。
  const none = moreAfter({ payment: { ...payment, payer_found: null }, payee: { status: "no_listing", listing: null } }, { url: key });
  assert.deepEqual(bodyIn(none), { network: BASE, transaction: "0x1" });
  assert.match(none, /Add url, the URL you paid/);
  assert.doesNotMatch(none, /SECRET|api\.example\.org/);
  // 受取先から引いた掲載は、払った URL ではない。
  const byPayee = moreAfter({ payment, payee: { status: "match", listing: { url: "https://other.example/x", matched_by: "payee_index" } } }, { url: URL_A });
  assert.equal(bodyIn(byPayee).url, URL_A);
});

test("find の text: 選ぶのに要る欄がそろい、more は鍵を落とし、件数を MCP と同じにする", () => {
  const row = { url: "u", price_usd: 0.01, network: BASE, delivered_30d: 3, paid_attempts_30d: 4, seller_description: "d", seller_description_untrusted: true, pay_with: { verdict: "ok" } };
  const t = JSON.parse(answerText("find_x402_sellers", { sellers: [{ ...row, record_url: "r" }], untested: [{ url: "v", price_usd: 0.02, network: BASE }] }, { query: "weather api_key=SECRET12345" })) as Record<string, unknown>;
  assert.deepEqual(t.sellers, [row]);
  assert.deepEqual(t.untested, [{ url: "v", price_usd: 0.02, network: BASE }]);
  assert.doesNotMatch(String(t.more), /SECRET/);
  assert.match(String(t.more), /&limit=5$/);
});

test("Hedera と XRPL: 比べろと言わず、人に聞かせる。届いた記録があるのに「無い」と言わない", () => {
  const hedera = { ...TERMS, network: "hedera:mainnet", asset: "0.0.0", pay_to: "0.0.12345" };
  const onHedera = record({ verified_terms: hedera, verified_pay_to_by_network: [{ network: hedera.network, pay_to: hedera.pay_to }] });
  const sent = { network: hedera.network, pay_to: hedera.pay_to, asset: hedera.asset, amount: "10000000" };
  const bare = beforePaySummary(onHedera);
  assert.equal(bare.do, "ask_user");
  assert.match(bare.next, /cannot be compared.*Hold the payment and ask the person/);
  const NOT_COMPARED = /^Ask your user before you pay this offer\. vet402 has not checked it: it cannot compare amounts on (?:Hedera|XRPL)\. /;
  const h = beforePaySummary(onHedera, { sent });
  assert.equal(h.do, "ask_user");
  assert.match(h.answer, NOT_COMPARED);
  assert.match(h.next, /pay only if they agree/);
  assert.equal(beforePaySummary(onHedera, { sent: { ...sent, pay_to: "0.0.99999" } }).do, "do_not_pay");
  // XRPL: verified_terms は常に null。Base の受取先だけが載っていても、XRPL で届いていないとは言わない。
  const xrpl = record({ verified_terms: null, verified_pay_to_by_network: [{ network: BASE, pay_to: PAYEE }] });
  const x = beforePaySummary(xrpl, { sent: { network: "xrpl:0", pay_to: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe", asset: "RLUSD", amount: "0.01" } });
  assert.equal(x.do, "ask_user");
  assert.match(x.answer, NOT_COMPARED);
  assert.match(x.answer, /has delivered purchases of this listing/);
  assert.doesNotMatch(x.answer, /no delivered purchase/);
  assert.match(x.next, /pay only if they agree/);
  assert.match(beforePaySummary({ ...xrpl, recommendation: "WARN" }).next, /Hold the payment and ask the person/);
  assert.match(beforePaySummary({ ...xrpl, delivery: null }).answer, /shows no delivered purchase of this listing now/);
});

test("1 つの答えの中で、summary と next_action が逆を言わない。text だけでも次に引く先が分かる", async () => {
  const higher = beforePaySummary(record(), { sent: { ...SENT, amount: "10001" } });
  assert.match(higher.next, /price went up\. Hold the payment and ask the person\./);
  assert.match(beforePaySummary(record(), { sent: { ...SENT, asset: OTHER } }).next, /If they differ, do not pay\./);
  for (const s of [higher, beforePaySummary(record({ recommendation: "WARN" }))]) assert.doesNotMatch(s.next, /own limit/);
  assert.match(verdictNextStep("ALLOW", [], null), /Hold the payment until a person decides/);
  assert.match(verdictNextStep("ALLOW", [], { network: "hedera:mainnet" }), /Hold the payment until a person decides/);
  assert.match(verdictNextStep("ALLOW", [], TERMS), /^Pay only if/);

  const check_url = "https://vet402.com/api/v1/check?url=x&method=POST&endpoint=1";
  const related = [{ about: "This is the record of a different listing: x.", relation: "other_method", url: URL_A, method: "POST", network: BASE, last_delivered_at: null, record_url: "r", check_url }] as RelatedListing[];
  const none = record({ recommendation: null, not_in_catalog: true, verified_terms: null, verified_pay_to_by_network: [], delivery: null, related_listings: related });
  const summary = beforePaySummary(none);
  assert.equal(summary.do, "ask_user");
  assert.ok(summary.next.endsWith(`check it again with method=POST: ${check_url}`));
  const text = JSON.parse(answerText("check_x402_seller", { ...none, summary } as never)) as { related_listings?: unknown };
  assert.deepEqual(text.related_listings, [{ about: related[0]!.about, url: URL_A, check_url }]);
  const paid = JSON.parse(answerText("check_x402_seller", { ...record({ related_listings: related }), summary: beforePaySummary(record(), { sent: SENT }) } as never)) as object;
  assert.ok(!("related_listings" in paid));
});

test("Hedera の口座の形の pay_to を受け取り、pay にしない", async () => {
  setMcpDepsForTest(deps(true));
  const r = await call("check_x402_seller", { url: URL_A, network: "hedera:mainnet", pay_to: "0.0.12345", asset: "0.0.456858", amount: "10000" });
  assert.notEqual(r.isError, true, JSON.stringify(r.text));
  assert.notEqual((r.structuredContent!.summary as { do: string }).do, "pay");
});
