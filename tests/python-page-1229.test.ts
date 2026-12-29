// /docs/python.md の、そのまま動く Python（2026-12-29）。頁に載る文字列を取り出し、PyPI の公式の x402 で、別の process として動かす。
// 店・確認役・鎖は公式の x402 の部品（tests/_official-x402-seller.mjs）、vet402 の答えは本物の handlePresign。外へは何も出ない。
// uv の無い機械（CI）では動かす試験を飛ばす。その時も、頁のプログラムが最後に動かして確かめた文字と同じかは TESTED_SHA256 で必ず見る。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { handlePresign } from "@/lib/api/presign-handler";
import { PYTHON_X402_VERSION, renderPythonMarkdown } from "@/lib/front-door/python-page";
import type { McpDeps } from "@/lib/mcp/tools";
import { createOfficialWorld, relayWorld, NETWORK, SELLER, USDC } from "./_official-x402-seller.mjs";

/** プログラムを変えたら、uv のある機械でこの試験を通してから、出た値に替える。 */
const TESTED_SHA256 = "a5b8d363364d90ea7c5b19d95b8d8cf3b28ee68d8842ad08e0d38d55a3f4c9f1";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PAGE = renderPythonMarkdown();
const PROGRAM = /```python\n([\s\S]*?)\n```/.exec(PAGE)![1]!;
const URL_IN_PROGRAM = "https://api.example.com/v1/quote";
const OTHER = "0x000000000000000000000000000000000000dEaD";
const hasUv = spawnSync("uv", ["--version"]).status === 0;
const skip = hasUv ? false : "uv is not installed";
const root = mkdtempSync(join(tmpdir(), "python-page-"));
after(() => {
  __setCheckSellerCacheForTests(null);
  rmSync(root, { recursive: true, force: true });
});

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
const unb64 = (s: string) => JSON.parse(Buffer.from(s, "base64").toString("utf8")) as Any;

type Record_ = { verdict?: string; listed?: boolean; payTo?: string; amount?: string };
type Setup = {
  path?: string;
  record?: Record_ | ((url: string) => Record_);
  presign?: () => Promise<Response>;
  seller?: (url: URL, paid: boolean, next: () => Promise<Response>) => Promise<Response>;
  edit?: [string, string][];
};

/** vet402 の記録 1 件ぶんの部品。答えを組むのは本物の handlePresign。 */
function depsFor(url: string, payTo: string, r: Record_): McpDeps {
  const at = "2026-12-20T00:00:00.000Z";
  const pay_to = r.payTo ?? payTo;
  return {
    now: () => new Date("2026-12-29T00:00:00.000Z"),
    resolve: async () => (r.listed === false ? { resource: null, endpoints: [] } : { resource: { observatory_id: "00000000-0000-0000-0000-0000000000a1", canonical_url: url, method: "GET" }, endpoints: [] }),
    decide: async () => ({
      recommendation: r.verdict ?? "ALLOW", reason_codes: ["l0_pass"], reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: at }, l2: { status: "undeclared" }, payees: [`${NETWORK}:${pay_to}`] },
      verified_terms: { purchase_id: `${NETWORK}:0xabc`, pay_to, asset: USDC, amount: r.amount ?? "10000", decimals: 6, network: NETWORK, scheme: "exact", protocol: "x402", verified_at: at },
      verified_pay_to_by_network: [{ network: NETWORK, pay_to, purchase_id: `${NETWORK}:0xabc`, verified_at: at }],
      scoredAt: at, freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null, rules_version: "test",
    }),
    l1Purchases: async () => [], sellerPage: {}, hostExtras: async () => ({}),
  } as unknown as McpDeps;
}

let runs = 0;
async function runProgram(o: Setup = {}) {
  __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0]);
  const w: Any = createOfficialWorld();
  const real = w.fetch;
  const asked: { url: string; headers: string[]; body: Any }[] = [];
  w.fetch = async (input: Any, init: Any) => {
    const url = new URL(String(input) === URL_IN_PROGRAM ? `${SELLER}${o.path ?? "/v2/quote"}` : String(input));
    if (url.hostname === "vet402.com") {
      const body = JSON.parse(Buffer.from(init.body).toString("utf8"));
      asked.push({ url: String(input), headers: Object.keys(init.headers), body });
      if (o.presign) return o.presign();
      const record = typeof o.record === "function" ? o.record(body.url) : (o.record ?? {});
      return handlePresign(new Request(url, { method: init.method, headers: init.headers, body: init.body }), depsFor(body.url, w.payTo, record));
    }
    const h = new Headers(init?.headers);
    const next = () => real(url.href, init) as Promise<Response>;
    return o.seller ? o.seller(url, h.has("payment-signature") || h.has("x-payment"), next) : next();
  };
  const relay = await relayWorld(w);
  const at = join(root, String(++runs));
  let code = PROGRAM;
  for (const [from, to] of o.edit ?? []) {
    assert.equal(code.split(from).length, 2, `the program has "${from}" once`);
    code = code.replace(from, to);
  }
  writeFileSync(`${at}.py`, code);
  const child = spawn("uv", ["run", "-q", "--no-project", "--python", "3.12", "--with", `x402[evm,httpx]==${PYTHON_X402_VERSION}`, "python", resolve("tests/_relay_httpx.py"), `${at}.py`], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: tmpdir(), WORLD_RELAY: relay.url, SIGNATURES: `${at}.sig`, EVM_PRIVATE_KEY: w.buyerKey } as unknown as NodeJS.ProcessEnv,
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const exit = await new Promise((r) => child.once("close", r));
  await relay.close();
  const signatures = existsSync(`${at}.sig`) ? readFileSync(`${at}.sig`, "utf8").trim().split("\n").length : 0;
  return { w, out, err, exit, asked, signatures, payments: w.seen.authorizations.length as number, moved: w.moved() as bigint, egress: w.seen.egress as string[] };
}

/** 402 の見出しを読み、中身を替えて返す。 */
async function withOffer(res: Response, change: (offer: Any) => Any): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set("payment-required", b64(change(unb64(headers.get("payment-required")!))));
  return new Response("{}", { status: 402, headers });
}
const WITH_V1: [string, string] = ["x402Client().register(NETWORK, ExactEvmScheme(account))", '__import__("x402.mechanisms.evm.exact", fromlist=["x"]).register_exact_evm_client(x402Client(), account)'];
const DIRECT: [string, string] = ["x402AsyncTransport(client, Vet402Transport())", "x402AsyncTransport(client, httpx.AsyncHTTPTransport())"];

type Case = [name: string, setup: Setup, signatures: number, payments: number, moved: bigint, says: RegExp];
const CASES: Case[] = [
  ["ALLOW", {}, 1, 1, 10_000n, /^$/],
  ["ALLOW, price lower than the record", { record: { amount: "20000" } }, 1, 1, 10_000n, /^$/],
  ["ALLOW, three offers and one matches", {
    seller: async (_u, paid, next) => (paid ? next() : withOffer(await next(), (o) => ({ ...o, accepts: [{ ...o.accepts[0], payTo: OTHER }, { ...o.accepts[0], network: "eip155:137" }, o.accepts[0]] }))),
  }, 1, 1, 10_000n, /^$/],
  ["WARN", { record: { verdict: "WARN" } }, 0, 0, 0n, /^Refused\. .*WARN/m],
  ["BLOCK", { record: { verdict: "BLOCK" } }, 0, 0, 0n, /^Refused\. Do not pay.*BLOCK/m],
  ["no record", { record: { listed: false } }, 0, 0, 0n, /^Refused\. vet402 has no listing for this URL/m],
  ["vet402 answers 500", { presign: async () => new Response("{}", { status: 500 }) }, 0, 0, 0n, /^Refused\. .*500/m],
  ["vet402 answers with something else", { presign: async () => Response.json({ ok: true }) }, 0, 0, 0n, /^Refused\. /m],
  ["vet402 does not answer", { presign: () => new Promise((r) => setTimeout(() => r(new Response("{}")), 4_000).unref()), edit: [["timeout=15", "timeout=1"]] }, 0, 0, 0n, /^Refused\. .*Timeout/m],
  ["another recipient", { record: { payTo: OTHER } }, 0, 0, 0n, /^Refused\. Do not pay/m],
  ["price above MAX_UNITS", { edit: [["MAX_UNITS = 50_000", "MAX_UNITS = 9_999"]] }, 0, 0, 0n, /^Refused\. No offer .* inside MAX_UNITS/m],
  ["price equal to MAX_UNITS", { edit: [["MAX_UNITS = 50_000", "MAX_UNITS = 10_000"]] }, 1, 1, 10_000n, /^$/],
  ["another token on Base", {
    seller: async (_u, paid, next) => (paid ? next() : withOffer(await next(), (o) => ({ ...o, accepts: [{ ...o.accepts[0], asset: OTHER }] }))),
  }, 0, 0, 0n, /^Refused\. No offer in USDC on Base/m],
  ...["-10000", "0", "0.5", "10_000", "１００００"].map((amount): Case => [`an amount of ${amount}`, {
    seller: async (_u, paid, next) => (paid ? next() : withOffer(await next(), (o) => ({ ...o, accepts: [{ ...o.accepts[0], amount }] }))),
    presign: async () => Response.json({ recommendation: "ALLOW", matching_accepts: [0], summary: "" }),
  }, 0, 0, 0n, /^Refused\. No offer in USDC on Base/m]),
  ["a seller that does not finish", {
    seller: () => new Promise((r) => setTimeout(() => r(new Response("{}")), 6_000).unref()), edit: [["request), 120)", "request), 1)"]],
  }, 0, 0, 0n, /TimeoutError/],
  ["ALLOW and no offer matches", { presign: async () => Response.json({ recommendation: "ALLOW", matching_accepts: [], summary: "none matches" }) }, 0, 0, 0n, /^Refused\. none matches/m],
  ["price above the record", { record: { amount: "9999" } }, 0, 0, 0n, /^Refused\. Do not pay/m],
  ["version 1 402 in the body", { path: "/v1/quote", edit: [WITH_V1] }, 0, 0, 0n, /^Refused\. The 402 is not x402 version 2/m],
  ["version 1 402 in the header", {
    path: "/v1/quote", edit: [WITH_V1],
    seller: async (_u, paid, next) => { const res = await next(); return paid ? res : new Response("{}", { status: 402, headers: { "payment-required": b64(await res.json()) } }); },
  }, 0, 0, 0n, /^Refused\. The 402 is not x402 version 2/m],
  ["a 402 that is not x402", { seller: async () => new Response("pay me", { status: 402 }) }, 0, 0, 0n, /^Refused\. The 402 is not x402 version 2/m],
];

test("signatures and payments received, case by case", { skip }, async (t) => {
  const table: string[] = [];
  for (const [name, setup, signatures, payments, moved, says] of CASES) {
    const r = await runProgram(setup);
    table.push(`${name} | signatures ${r.signatures} | payments received ${r.payments} | moved ${r.moved}`);
    assert.deepEqual([r.signatures, r.payments, r.moved], [signatures, payments, moved], `${name}\n${r.err}`);
    assert.match(r.err, says, name);
    assert.equal(r.exit, moved > 0n ? 0 : 1, name);
    if (moved > 0n) assert.equal(JSON.parse(r.out).ok, true, name);
    assert.deepEqual(r.egress, [], name);
  }
  t.diagnostic(`\n${table.join("\n")}`);
});

test("without the check in place the same seller is paid on BLOCK and on a version 1 402", { skip }, async () => {
  const blocked = await runProgram({ record: { verdict: "BLOCK" }, edit: [DIRECT] });
  assert.deepEqual([blocked.signatures, blocked.payments, blocked.asked.length], [1, 1, 0]);
  const v1 = await runProgram({ path: "/v1/quote", edit: [DIRECT, WITH_V1] });
  assert.deepEqual([v1.signatures, v1.payments, v1.moved], [1, 1, 10_000n]);
});

test("one question per 402, none about the paid request, and no secret in it", { skip }, async () => {
  const r = await runProgram({
    path: "/v2/twice",
    edit: [['buy("GET", URL)', 'buy("POST", URL, json={"q": "private text"}, headers={"x-api-key": "sk-secret"})']],
  });
  assert.deepEqual([r.signatures, r.payments, r.asked.length, r.exit], [1, 1, 1, 1], r.err);
  assert.match(r.err, /^HTTP 402/m);
  const [ask] = r.asked;
  assert.equal(ask!.url, "https://vet402.com/api/v1/check/presign?network=eip155%3A8453");
  assert.deepEqual([ask!.body.url, ask!.body.method, Object.keys(ask!.body), Object.keys(ask!.body.challenge)], [URL_IN_PROGRAM, "POST", ["url", "method", "challenge"], ["x402Version", "accepts"]]);
  assert.ok(!ask!.headers.some((h) => /api-key|signature|payment|authorization/i.test(h)), ask!.headers.join());
  assert.doesNotMatch(JSON.stringify(r.asked), /private text|sk-secret/);
  assert.ok(!JSON.stringify(r.asked).includes(r.w.buyerKey.slice(2)));
});

test("after a redirect, vet402 is asked about the address that asks for the payment", { skip }, async () => {
  const elsewhere = `${SELLER}/v2/elsewhere`;
  const seller: Setup["seller"] = async (url, _paid, next) => (url.pathname === "/v2/quote" ? new Response(null, { status: 307, headers: { location: elsewhere } }) : next());
  const edit: [string, string][] = [["timeout=60)", "timeout=60, follow_redirects=True)"]];
  const stopped = await runProgram({ seller, edit, record: (url) => ({ verdict: url === elsewhere ? "BLOCK" : "ALLOW" }) });
  assert.deepEqual([stopped.signatures, stopped.payments, stopped.asked.map((a) => a.body.url)], [0, 0, [elsewhere]], stopped.err);
  const asWritten = await runProgram({ seller });
  assert.deepEqual([asWritten.signatures, asWritten.payments, asWritten.asked.length], [0, 0, 0]);
});

test("the page carries the program that was run, the version that was run, and stays short", () => {
  assert.equal(createHash("sha256").update(PROGRAM).digest("hex"), TESTED_SHA256, "run this file where uv is installed, then set TESTED_SHA256");
  assert.deepEqual([...PAGE.matchAll(/==(\d+\.\d+\.\d+)/g)].map((x) => x[1]), [PYTHON_X402_VERSION, PYTHON_X402_VERSION]);
  assert.ok(PAGE.length / 3.3 <= 1200, String(PAGE.length / 3.3));
  const prose = PAGE.replace(/```[\s\S]*?```/g, "");
  assert.doesNotMatch(prose, /—|;|\b(?:we|our|us)\b/i);
  assert.doesNotMatch(prose, /pip install vet402|python-sdk/);
  assert.match(prose, /`x402` refuses above 1 USDC until you call `set_spend_controls`/);
  for (const word of ["ALLOW", "WARN", "BLOCK", "NO RECORD", "NOT CHECKED", "Solana", "`requests`"]) assert.ok(prose.includes(word), word);
});
