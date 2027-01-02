// 答えの出だしと do・別の method の記録・時間切れの節・読んでいない網の返金・使わなかった語・text の宣言・差し込みの例（2026-12-29）。
import "./helpers/css-module-stub";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import type * as Sdk from "@vet402/sdk";
import type * as CoreClient from "@x402/core/client";
import type { ExactEvmScheme as EvmScheme } from "@x402/evm";
import AfterPaymentPage from "@/app/docs/after-payment/page";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import { beforePaySummary, type BeforePayInput, type SentTerms } from "@/lib/answer-summary/before-pay";
import { withReadableTerms } from "@/lib/answer-summary/check-terms";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { handleCheck, type CheckHandlerOptions } from "@/lib/api/check-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { X402_FETCH_HOOKS } from "@/lib/docs/safe-pay-page-text";
import { wordsNotInFirst } from "@/lib/find/terms";
import { answerText } from "@/lib/mcp/answer-text";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { registerVet402Tools, type McpDeps } from "@/lib/mcp/tools";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";
import { AUTHORIZATION_CHECK } from "@/lib/x402-errors/commands";
import { X402_ERRORS } from "@/lib/x402-errors/catalog";
import { TIMED_OUT } from "@/lib/x402-errors/index-columns";
import { renderX402ErrorsMarkdown } from "@/lib/x402-errors/markdown";
import { matchesX402Error } from "@/lib/x402-errors/match";
import { TIMED_OUT_TEXT } from "@/lib/x402-errors/shared-text";
import { loadSdk } from "./helpers/released-sdk";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
const OTHER = `0x${"d".repeat(40)}`;
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const TERMS = { pay_to: PAY_TO, asset: USDC, amount: "7000", decimals: 6, network: BASE, scheme: "exact", verified_at: "2026-12-25T06:01:44.136Z" };
const input = (over: Partial<BeforePayInput> = {}): BeforePayInput => ({
  recommendation: "ALLOW", not_in_catalog: false, reason_codes: ["l1_delivered"], reasons: [],
  delivery: { paid_attempts: 3, delivered: 3, settled_not_delivered: 0, window_days: 30 },
  verified_terms: TERMS, verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO }], pay_to_flags: [], ...over,
});
const same: SentTerms = { network: BASE, pay_to: PAY_TO, asset: USDC, amount: "7000" };

test("答えの 1 文目は do と同じ事を言い、判定の語より先に来る", () => {
  const lead: Record<string, RegExp> = {
    pay: /^The network, pay_to and asset you sent match this record, and the amount is (?:the same|lower)\. /,
    compare_first: /^Compare the (?:402 first|price with your own limit first)\. /,
    ask_user: /^(?:Ask (?:the person first|your user before you pay this offer)|Hold this payment)\. /,
    do_not_pay: /^Do not pay(?: this offer)?\. /,
  };
  const cases: [string, Partial<BeforePayInput>, SentTerms, boolean?][] = [
    ["pay", {}, same],
    ["compare_first", {}, {}],
    ["ask_user", {}, { ...same, amount: "9000" }],
    ["compare_first", {}, same, true],
    ["ask_user", { verified_terms: null, verified_pay_to_by_network: [] }, {}],
    ["ask_user", { verified_terms: { ...TERMS, network: "hedera:mainnet" } }, {}],
    ["ask_user", { recommendation: "WARN" }, {}],
    ["do_not_pay", { recommendation: "WARN", reason_codes: ["l1_latest_failed"] }, {}],
    ["do_not_pay", { recommendation: "BLOCK" }, {}],
    ["do_not_pay", {}, { ...same, pay_to: OTHER }],
    ["ask_user", {}, { ...same, network: SOLANA }],
    ["do_not_pay", { verified_pay_to_by_network: [] }, { ...same, pay_to: OTHER }],
    ["do_not_pay", { pay_to_flags: [{}] }, {}],
    ["ask_user", { recommendation: null, not_in_catalog: true }, {}],
    ["ask_user", { recommendation: null }, {}],
    ["ask_user", { recommendation: null, network_unmatched: true }, {}],
  ];
  for (const [want, over, sent, unusedLimit] of cases) {
    const s = beforePaySummary(input(over), { sent, unusedLimit });
    assert.equal(s.do, want, s.answer);
    assert.match(s.answer, lead[want]!);
    if (want !== "pay") assert.ok(!/^[^.]*\b(?:ALLOW|WARN|BLOCK)\b/.test(s.answer), s.answer);
  }
  assert.match(beforePaySummary(input()).answer, /^Compare the 402 first\. Past purchases: ALLOW\. Its last delivered purchase here was 0\.007 USDC/);
});

const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];
afterEach(() => __setCheckSellerCacheForTests(null));

const URL_A = "https://seller.example/v1/quote";
const ID = "00000000-0000-4000-8000-0000000000a7";
/** GET の掲載は無く、listed の method の掲載だけがある世界。 */
function otherMethodDeps(listed: Record<string, string | null>, over: Partial<McpDeps> = {}): McpDeps {
  const ids = Object.fromEntries(Object.keys(listed).map((m, i) => [m, ID.slice(0, -1) + i]));
  return {
    now: () => new Date("2026-12-29T00:00:00.000Z"),
    resolve: async (_url: string, opts: { method?: string }) =>
      opts.method && opts.method in listed ? { resource: { observatory_id: ids[opts.method], canonical_url: URL_A, method: opts.method }, endpoints: [] } : { resource: null, endpoints: [] },
    decide: async (req: { observatoryId: string }) => ({
      recommendation: listed[Object.keys(ids).find((m) => ids[m] === req.observatoryId)!], reason_codes: ["l0_pass"], reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [] },
      verified_terms: null, verified_pay_to_by_network: [], scoredAt: "2026-12-29T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null },
      spending_halted: false, evidence_age: null, rules_version: "2026-12-27.2",
    }),
    nearListings: async () => Object.keys(listed).map((method) => ({ observatory_id: ids[method]!, url: URL_A, method, network: BASE, resource_key: "seller.example/v1/quote" })),
    lastDeliveries: async () => [],
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
    ...over,
  } as unknown as McpDeps;
}
async function presign(deps: McpDeps, method = "GET", payTo = PAY_TO): Promise<Any> {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = { x402Version: 2, resource: { url: URL_A }, accepts: [{ scheme: "exact", network: BASE, amount: "7000", asset: USDC, payTo }] };
  const res = await handlePresign(new Request("https://vet402.com/api/v1/check/presign", { method: "POST", body: JSON.stringify({ challenge, url: URL_A, method }) }), deps);
  assert.equal(res.status, 200);
  return res.json();
}

test("presign: 記録が別の method だけにある時、その判定を先に言う。BLOCK を未知に見せない", async () => {
  const blocked = await presign(otherMethodDeps({ POST: "BLOCK" }));
  assert.deepEqual([blocked.not_in_catalog, blocked.recommendation, blocked.accepts[0].terms_match], [true, null, null]);
  assert.deepEqual(blocked.other_methods.map((o: Any) => [o.method, o.recommendation]), [["POST", "BLOCK"]]);
  assert.match(blocked.other_methods[0].check_url, /&method=POST$/);
  assert.match(blocked.summary, /^Do not pay before your user decides\. vet402 has a record of this URL with another method: POST \(BLOCK\)\./);
  assert.match(blocked.next_action, /^Do not pay before your user decides\. vet402 answers BLOCK for this URL with POST: https:/);
  assert.doesNotMatch(blocked.summary, /no listing for this URL/);

  const allowed = await presign(otherMethodDeps({ POST: "ALLOW" }));
  assert.match(allowed.summary, /^vet402 has a record of this URL with another method: POST \(ALLOW\)\. It has none for the method you asked about/);
  assert.match(allowed.next_action, /vet402 lists this URL with POST/);

  const none = await presign(otherMethodDeps({}));
  assert.equal("other_methods" in none, false);
  assert.match(none.summary, /^vet402 has no listing for this URL/);
  const listed = await presign(otherMethodDeps({ GET: "ALLOW", POST: "BLOCK" }));
  assert.equal(listed.not_in_catalog, false);
  assert.equal("other_methods" in listed, false, "聞かれた method の記録がある時は足さない");
  const down = await presign(otherMethodDeps({ POST: "BLOCK" }, { nearListings: async () => { throw new Error("down"); } } as Any));
  assert.deepEqual([down.recommendation, "other_methods" in down], [null, false]);
});

async function check(deps: McpDeps, query = "&method=GET", options: CheckHandlerOptions = { completeUrl: true, allowEndpointPin: true }): Promise<Any> {
  __setCheckSellerCacheForTests(passthrough);
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL_A)}${query}`), deps, options);
  assert.equal(res.status, 200);
  return res.json();
}
async function mcpCheck(deps: McpDeps, args: object = { method: "GET" }): Promise<{ full: Any; text: Any }> {
  const handlers = new Map<string, (args: object) => Promise<Any>>();
  registerVet402Tools({ registerTool: (name: string, _config: unknown, handler: never) => void handlers.set(name, handler) } as never, deps, { unavailable: false });
  const r = await handlers.get("check_x402_seller")!({ url: URL_A, ...args });
  return { full: r.structuredContent, text: JSON.parse(r.content[0].text) };
}

test("check と MCP check: 記録が別の method だけにある時、その判定を言う。recommendation は null のまま", async () => {
  for (const verdict of ["BLOCK", "WARN", "ALLOW", null] as const) {
    const world = () => otherMethodDeps({ POST: verdict });
    const mcp = await mcpCheck(world());
    assert.equal(checkSellerOutput.safeParse(mcp.full).success, true);
    for (const [mouth, b] of [["rest", await check(world())], ["mcp", mcp.full], ["mcp text", mcp.text]] as const) {
      const where = `${mouth} ${verdict}`;
      assert.deepEqual([b.not_in_catalog, b.recommendation, b.summary.do], [true, null, "ask_user"], where);
      assert.deepEqual(b.other_methods.map((o: Any) => [o.method, o.recommendation]), [["POST", verdict]], where);
      assert.match(b.other_methods[0].check_url, /&method=POST$/);
      const word = verdict ?? "no verdict";
      const stop = verdict === "BLOCK" ? "Do not pay before your user decides. " : "";
      assert.equal(b.summary.answer, `Ask the person first. ${stop}vet402 has a record of this URL with another method: POST (${word}). It has none for the method you asked about.`, where);
      if (verdict === "BLOCK") {
        assert.match(b.summary.next, /^Do not pay before your user decides\. vet402 answers BLOCK for this URL with POST: https:/, where);
        if (mouth !== "mcp text") assert.equal(b.next_action, b.summary.next, where);
        assert.doesNotMatch(JSON.stringify([b.summary, b.next_action]), /Pay only if your user allows/, where);
      } else {
        assert.match(b.summary.next, /^Unknown, neither good nor bad\..*check it with method=POST: https:\S+&method=POST$/, where);
        assert.doesNotMatch(String(b.next_action), /Do not pay before/, where);
      }
    }
  }
  const two = await check(otherMethodDeps({ POST: "ALLOW", PUT: "BLOCK" }));
  assert.match(two.summary.answer, /^Ask the person first\. Do not pay before your user decides\. .*POST \(ALLOW\), PUT \(BLOCK\)/);
  assert.match(two.next_action, /BLOCK for this URL with PUT/);
});

test("check: method を言わない問いは GET と POST を見たと言い、前置きの文字の答えも別の method の BLOCK を言う", async () => {
  const b = await check(otherMethodDeps({ PUT: "BLOCK" }), "");
  assert.match(b.summary.answer, /PUT \(BLOCK\)\. It has none for GET or POST\.$/);
  const first = (dropped: boolean) => urlPrefixAnswerText(b, URL_A, dropped).split("\n");
  assert.equal(first(false)[0], "NO RECORD. Do not pay before your user decides. vet402 has a record of this URL with another method: PUT (BLOCK). It has none for GET or POST.");
  assert.match(first(true)[0]!, /^CHECK THE FULL URL\. .* NO RECORD\. Do not pay before your user decides\. .*PUT \(BLOCK\)/);
  for (const dropped of [false, true]) {
    const next = first(dropped).find((l) => l.startsWith("Next: "))!;
    assert.match(next, /vet402 answers BLOCK for this URL with PUT: https:/);
    assert.doesNotMatch(next, /Pay only if your user allows/);
  }
  const allow = urlPrefixAnswerText(await check(otherMethodDeps({ PUT: "ALLOW" }), ""), URL_A, false);
  assert.match(allow, /^NO RECORD\. vet402 has a record of this URL with another method: PUT \(ALLOW\)\./);
  assert.match(allow, /\nNext: Unknown, neither good nor bad\..*method=PUT: https:/);
  assert.equal("other_methods" in (await check(otherMethodDeps({ POST: "BLOCK" }), "")), false, "GET と POST は、method を言わない問いが自分で読む");
});

test("check: 足すのは、無料の口で掲載が無い時だけ。読めない時は前と同じ答え。数えも足さない", async () => {
  const plain = await check(otherMethodDeps({}));
  assert.equal("other_methods" in plain, false);
  assert.match(plain.summary.answer, /^Ask the person first\. vet402 has no record of this URL, so it cannot say whether it delivers\.$/);
  const broken = { nearListings: async () => { throw new Error("down"); } } as Any;
  assert.deepEqual(await check(otherMethodDeps({ POST: "BLOCK" }, broken)), plain);
  let near = 0;
  const counted = { nearListings: async () => (near++, []) } as Any;
  const listed = await check(otherMethodDeps({ GET: "ALLOW", POST: "BLOCK" }, counted));
  assert.deepEqual([listed.recommendation, "other_methods" in listed, near], ["ALLOW", false, 0], "聞かれた method の掲載がある時は読みもしない");
  await check(otherMethodDeps({}, counted), "&method=GET", {});
  assert.equal(near, 1, "有料の check は、前からの近い出品の読みだけ");
  const paid = await check(otherMethodDeps({ POST: "BLOCK" }), "&method=GET", {});
  assert.deepEqual(["other_methods" in paid, "summary" in paid], [false, false], "有料の check は変わらない");
  const usage = async (listed: Record<string, string>) => {
    const chains: string[] = [];
    const base = otherMethodDeps(listed) as Any;
    const decide = async (req: Any) => ({ ...(await base.decide(req)), verified_terms: TERMS });
    const b = await check({ ...base, decide, captureUsageNetwork: (c: string) => void chains.push(c) });
    return [b.not_in_catalog, chains];
  };
  assert.deepEqual(await usage({ GET: "ALLOW" }), [false, [BASE]]);
  assert.deepEqual(await usage({ POST: "ALLOW" }), [true, []], "別の method の読みは、使用量の網に数えない");
});

const refunds = (over = {}) => ({ window_days: 30, networks_read: [BASE], read_through: null, failures_counted: 0, paid_units: "0", refunded_units: "0", refund_rate: null, ...over });
test("返金: 売り手の網を読んでいない時は 0 と言わず、理由を 1 語で言う。読んだ網の数はそのまま", () => {
  const ask = (network: string | null, r: Any = refunds()): Any => withReadableTerms({ recommendation: "ALLOW", verified_terms: network ? { ...TERMS, network } : null, refunds: r, l1_purchases: [] });
  assert.deepEqual([ask(SOLANA).refunds, ask(SOLANA).refunds_not_read], [null, "network"]);
  for (const [n, r] of [[BASE, refunds()], ["base", refunds()], [null, refunds()], [SOLANA, refunds({ failures_counted: 2, paid_units: "20" })]] as const) {
    const out = ask(n, r);
    assert.deepEqual([out.refunds, "refunds_not_read" in out], [r, false], String(n));
  }
  const none = withReadableTerms({ recommendation: "WARN", verified_terms: null, refunds: refunds(), l1_purchases: [{ network: SOLANA }] }) as Any;
  assert.equal(none.refunds_not_read, "network", "届いた購入が無い時は、試した網で決める");
  assert.equal(ask(SOLANA, null).refunds_not_read, undefined);
  assert.equal(checkSellerOutput.shape.refunds_not_read.safeParse("network").success, true);
});

test("find: 先頭の行にある語だけを、使わなかった語から外す", () => {
  assert.deepEqual(wordsNotInFirst(["text", "zebra"], [["weather", "text"], ["weather"]]), ["zebra"]);
  assert.deepEqual(wordsNotInFirst(["text", "zebra"], [["weather"], ["weather", "text"]]), ["text", "zebra"], "下の行だけが持つ語も言う");
  assert.deepEqual(wordsNotInFirst(["zebra"], []), ["zebra"]);
});

test("MCP の text: reason が指す declared に、名前・場所・型だけがある", () => {
  const field = (name: string) => ({ in: "query", name, type: "string", note: "seller words", one_of: ["a"], example: "x" });
  const out = { summary: { do: "compare_first" }, recommendation: "ALLOW", call_with: { method: "GET", url: URL_A, query: null, body: null, source: "seller_declared", ready: false, reason: "declared.unmarked lists them.", declared: { by: "seller", required: [field("q")], optional: ["lang"], unmarked: [field("city")] } } };
  const got = JSON.parse(answerText("check_x402_seller", out as Any)).call_with.declared;
  assert.deepEqual(got, { by: "seller", required: [{ in: "query", name: "q", type: "string" }], optional: ["lang"], unmarked: [{ in: "query", name: "city", type: "string" }] });
  assert.equal("declared" in JSON.parse(answerText("check_x402_seller", { call_with: { ...out.call_with, reason: null } } as Any)).call_with, false);
});

test("時間切れの節: /errors と同じ確かめ方を載せ、台本が出す 4 つの答えの意味を言い、期限が先・確定した block が後の順で言う", async () => {
  const words = TIMED_OUT_TEXT.results.map((r) => r.word);
  assert.deepEqual([...words].sort(), [...new Set([...AUTHORIZATION_CHECK.matchAll(/"(USED|STILL OPEN|EXPIRED UNUSED|UNREADABLE):/g)].map((m) => m[1]!))].sort());
  const may = TIMED_OUT_TEXT.results.filter((r) => /You can sign a new one/.test(r.means)).map((r) => r.word);
  assert.deepEqual(may, ["EXPIRED UNUSED"], "署名し直してよいのは 1 つだけ");
  assert.match(TIMED_OUT_TEXT.order, /First validBefore passes\. Then a finalized block dated after it shows authorizationState false/);
  assert.ok(typeof AfterPaymentPage === "function");
  const page = readFileSync("src/app/docs/after-payment/page.tsx", "utf8");
  assert.match(page, /id="timed-out"[\s\S]*Timed out, no hash[\s\S]*code=\{AUTHORIZATION_CHECK\}/);
  assert.doesNotMatch(page, /python3|0xe94a0102/, "写しは commands.ts の 1 つ");
  const md = renderX402ErrorsMarkdown();
  assert.ok(md.includes(`[${TIMED_OUT.text}](https://vet402.com${TIMED_OUT.path}.md)`), md.slice(md.indexOf("Timed out") - 20, md.indexOf("Timed out") + 80));
  assert.ok(md.indexOf(TIMED_OUT.text) < md.indexOf(X402_ERRORS[0]!.text), "表の先頭");
  assert.match(readFileSync("src/app/errors/page.tsx", "utf8"), /rows=\{\[\{ \.\.\.TIMED_OUT, href:/);
  for (const q of ["timeout", "TypeError: fetch failed", "ETIMEDOUT"]) assert.equal(matchesX402Error(q, TIMED_OUT), true, q);
});

const require = createRequire(import.meta.url);
/** @x402/fetch の wrapFetchWithPayment と同じ手順（402 を読む → client が作る → もう 1 度送る）。本物の @x402/fetch 2.35.0 でも同じ文を動かした。 */
const wrapFetchWithPayment = (doFetch: typeof fetch, client: CoreClient.x402Client) => async (url: string) => {
  const { x402HTTPClient } = require("@x402/core/client") as typeof CoreClient;
  const http = new x402HTTPClient(client);
  const first = await doFetch(url);
  if (first.status !== 402) return first;
  const required = http.getPaymentRequiredResponse((n) => first.headers.get(n), await first.json().catch(() => undefined));
  return doFetch(url, { headers: http.encodePaymentSignatureHeader(await http.createPaymentPayload(required)) });
};

test("safe-pay の x402 client の例: 書いたまま動き、条件の合う ALLOW だけが署名に進む", async () => {
  assert.ok((await renderDocsMarkdown("safe-pay")).includes(X402_FETCH_HOOKS));
  assert.deepEqual([...X402_FETCH_HOOKS.matchAll(/from "([^"]+)"/g)].map((m) => m[1]), ["@x402/fetch", "@x402/evm", "@vet402/sdk"]);
  const sdk: typeof Sdk = await loadSdk();
  const { x402Client } = require("@x402/core/client") as typeof CoreClient;
  const { ExactEvmScheme } = require("@x402/evm") as { ExactEvmScheme: typeof EvmScheme };
  const code = X402_FETCH_HOOKS.replace(/^import .*$/gm, "");
  const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<Response>;
  const sample = new AsyncFunction("wrapFetchWithPayment", "x402Client", "ExactEvmScheme", "vet402BeforePay", "vet402BeforePaymentHook", "account", "url", "fetch", `${code}\nreturn res;`);
  const buy = async (verdict: "ALLOW" | "WARN" | "BLOCK" | null, match: boolean | null, status = 200) => {
    const w: Any = createOfficialWorld({ verdict: verdict ?? "WARN" });
    let signed = 0;
    const account = { address: w.buyer.address, signTypedData: (t: Any) => (signed++, w.buyer.signTypedData(t)) };
    const real = globalThis.fetch;
    const doFetch = (async (i: Any, init: Any) => {
      const u = new URL(String(i?.url ?? i));
      if (u.hostname !== "vet402.com") return w.fetch(i, init);
      if (status !== 200) return Response.json({ error: "x" }, { status });
      if (u.pathname.endsWith("/check/presign")) {
        const sent = JSON.parse(String(init.body)).challenge.accepts as Any[];
        return Response.json({ recommendation: verdict, not_in_catalog: verdict === null, reason_codes: ["x"], accepts: sent.map((a, index) => ({ index, scheme: a.scheme, network: a.network, asset: a.asset, amount: a.amount, pay_to: a.payTo, terms_match: match, reason_codes: match === false ? ["payee_mismatch"] : [] })) });
      }
      if (verdict === null && u.pathname.endsWith("/resolve")) return Response.json({ resource: null });
      return w.fetch(i, init);
    }) as typeof fetch;
    globalThis.fetch = doFetch;
    try {
      const res = await sample(wrapFetchWithPayment, x402Client, ExactEvmScheme, sdk.vet402BeforePay, sdk.vet402BeforePaymentHook, account, `${SELLER}/v2/quote`, doFetch).catch((e: Error) => e.message);
      return { signed, moved: w.moved() as bigint, res };
    } finally {
      globalThis.fetch = real;
    }
  };
  const good = await buy("ALLOW", true);
  assert.deepEqual([good.signed, good.moved, (good.res as Response).status], [1, 10_000n, 200]);
  for (const [verdict, match, status, why] of [["ALLOW", false, 200, /do not match/], ["WARN", true, 200, /WARN/], ["BLOCK", true, 200, /BLOCK/], [null, null, 200, /no record/], ["ALLOW", true, 503, /could not be read/]] as const) {
    const r = await buy(verdict, match, status);
    assert.deepEqual([r.signed, r.moved], [0, 0n], `${verdict} ${match} ${status}`);
    assert.match(String(r.res), why);
  }
});
