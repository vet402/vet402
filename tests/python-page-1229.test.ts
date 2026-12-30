// /docs/python.md の、そのまま動く Python（2026-12-29）。頁に載る文字列を取り出し、PyPI の公式の x402 で、別の process として動かす。
// 店・確認役・鎖は公式の x402 の部品（tests/_official-x402-seller.mjs）、vet402 の答えは本物の handlePresign。外へは何も出ない。
// uv の無い機械（CI）では動かす試験を飛ばす。その時も、頁のプログラムが最後に動かして確かめた文字と同じかは TESTED_SHA256 で必ず見る。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { handlePresign } from "@/lib/api/presign-handler";
import { PYTHON_X402_VERSION, renderPythonMarkdown } from "@/lib/front-door/python-page";
import type { McpDeps } from "@/lib/mcp/tools";
import { createOfficialWorld, relayWorld, NETWORK, SELLER, USDC } from "./_official-x402-seller.mjs";

/** プログラムを変えたら、uv のある機械でこの試験を通してから、出た値に替える。 */
const TESTED_SHA256 = "5a81e7303ae0bb4c4627fb5d05d8c3d3e9b5dab995e3883837eb99ff1abbb749";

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
  /** 同じ buy.py をもう一度動かす時の、共通の名前。 */
  at?: string;
  /** 売り手が支払いを受けた後に、プログラムを kill -9 する。 */
  killWhenPaid?: boolean;
  env?: Record<string, string>;
  /** closed: 出力先が無いまま始める。gone: 読み手が先にいなくなる。 */
  stdout?: "closed" | "gone";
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
  let code = PROGRAM;
  for (const [from, to] of o.edit ?? []) {
    assert.equal(code.split(from).length, 2, `the program has "${from}" once`);
    code = code.replace(from, to);
  }
  const relay = await relayWorld(w);
  const at = o.at ?? join(root, String(++runs));
  const pending = `${at}.py.pending`;
  writeFileSync(`${at}.py`, code);
  const child = spawn("uv", ["run", "-q", "--no-project", "--python", "3.12", "--with", `x402[evm,httpx]==${PYTHON_X402_VERSION}`, ...(o.stdout === "closed" ? ["sh", "-c", 'exec "$@" >&-', "sh"] : []), "python", resolve("tests/_relay_httpx.py"), `${at}.py`], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: tmpdir(), WORLD_RELAY: relay.url, SIGNATURES: `${at}.sig`, EVM_PRIVATE_KEY: w.buyerKey, ...o.env } as unknown as NodeJS.ProcessEnv,
    detached: true, // uv と python をまとめて止めるため
  });
  if (o.killWhenPaid) {
    const watch = setInterval(() => {
      if (w.moved() === 0n) return;
      clearInterval(watch);
      process.kill(-child.pid!, "SIGKILL");
    }, 20);
    child.once("close", () => clearInterval(watch));
  }
  if (o.stdout === "gone") child.stdout.destroy();
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const exit = await new Promise((r) => child.once("exit", (code) => (child.stderr.closed ? r(code) : child.stderr.once("close", () => r(code)))));
  if (o.stdout === undefined && !child.stdout.closed) await new Promise((r) => child.stdout.once("close", r));
  await relay.close();
  const signatures = existsSync(`${at}.sig`) ? readFileSync(`${at}.sig`, "utf8").trim().split("\n").length : 0;
  return { w, pending, left: existsSync(pending), saved: `${at}.py.answer`, out, err, exit, asked, signatures, payments: w.seen.authorizations.length as number, moved: w.moved() as bigint, egress: w.seen.egress as string[] };
}

/** 402 の見出しを読み、中身を替えて返す。 */
async function withOffer(res: Response, change: (offer: Any) => Any): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set("payment-required", b64(change(unb64(headers.get("payment-required")!))));
  return new Response("{}", { status: 402, headers });
}
const WITH_V1: [string, string] = ["x402Client().register(NETWORK, ExactEvmScheme(account))", '__import__("x402.mechanisms.evm.exact", fromlist=["x"]).register_exact_evm_client(x402Client(), account)'];
const DIRECT: [string, string] = ["x402AsyncTransport(client, gate)", "x402AsyncTransport(client, httpx.AsyncHTTPTransport())"];

const allow = async () => Response.json({ recommendation: "ALLOW", matching_accepts: [0], summary: "" });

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
    presign: allow,
  }, 0, 0, 0n, /^Refused\. No offer in USDC on Base/m]),
  ["a seller that does not finish", {
    seller: () => new Promise((r) => setTimeout(() => r(new Response("{}")), 6_000).unref()), edit: [["timeout=120)", "timeout=1)"]],
  }, 0, 0, 0n, /^Refused\. No answer in 120 s\.$/m],
  ["ALLOW and no offer matches", { presign: async () => Response.json({ recommendation: "ALLOW", matching_accepts: [], summary: "none matches" }) }, 0, 0, 0n, /^Refused\. none matches/m],
  ["price above the record", { record: { amount: "9999" } }, 0, 0, 0n, /^Refused\. Do not pay/m],
  ["version 1 402 in the body", { path: "/v1/quote", edit: [WITH_V1] }, 0, 0, 0n, /^Refused\. The 402 is not x402 version 2/m],
  ["version 1 402 in the header", {
    path: "/v1/quote", edit: [WITH_V1],
    seller: async (_u, paid, next) => { const res = await next(); return paid ? res : new Response("{}", { status: 402, headers: { "payment-required": b64(await res.json()) } }); },
  }, 0, 0, 0n, /^Refused\. The 402 is not x402 version 2/m],
  ["a price that x402 itself does not sign", {
    seller: async (_u, paid, next) => (paid ? next() : withOffer(await next(), (o) => ({ ...o, accepts: [{ ...o.accepts[0], amount: "2000000" }] }))),
    presign: allow, edit: [["MAX_UNITS = 50_000", "MAX_UNITS = 5_000_000"]],
  }, 0, 0, 0n, /^No answer\. PaymentError\((?!.*may have paid)/m],
  ["the seller cannot be reached", { seller: async () => { throw new TypeError("down"); } }, 0, 0, 0n, /^No answer\. (?!.*may have paid)/m],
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
    assert.equal(r.left, false, name);
    if (moved > 0n) assert.equal(JSON.parse(r.out).ok, true, name);
    assert.deepEqual(r.egress, [], name);
  }
  t.diagnostic(`\n${table.join("\n")}`);
});

const EARLIER = /^Refused\. An earlier payment has no known result\. /;
const later = (ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref());

/** 控えが残った後の 2 回目。売り手にも vet402 にも聞かず、署名もしない。控えを消せば次は払える。 */
async function secondRunSignsNothing(first: Awaited<ReturnType<typeof runProgram>>, at: string) {
  assert.deepEqual([first.signatures, first.payments, first.moved, first.left], [1, 1, 10_000n, true], first.err);
  const note = JSON.parse(readFileSync(first.pending, "utf8"));
  assert.deepEqual([note.url, note.accepts[0].payTo, note.accepts.length], [URL_IN_PROGRAM, first.w.payTo, 1]);
  assert.ok(note.accepts[0].maxTimeoutSeconds > 0);
  const again = await runProgram({ at });
  assert.match(again.err, EARLIER);
  for (const words of [again.pending, "payTo", "https://vet402.com/tx/base/<hash>", "maxTimeoutSeconds", "Then delete the file."]) assert.ok(again.err.includes(words), words);
  assert.deepEqual([again.signatures - 1, again.payments, again.w.seen.seller.length, again.asked.length, again.exit, again.left], [0, 0, 0, 0, 1, true]);
  rmSync(first.pending);
  const cleared = await runProgram({ at });
  assert.deepEqual([cleared.signatures - 1, cleared.payments, cleared.exit, cleared.left], [1, 1, 0, false], cleared.err);
}

test("a seller that goes silent after the payment: the run says so, and the next one signs nothing", { skip }, async () => {
  const at = join(root, "silent");
  const first = await runProgram({
    at, edit: [["timeout=120)", "timeout=1)"], ["(call, 600)", "(call, 2)"]],
    seller: async (_u, paid, next) => { const res = await next(); if (paid) await later(30_000); return res; },
  });
  assert.equal(first.exit, 1);
  assert.match(first.err, /^No answer\. TimeoutError\(\)\. The wallet may have paid\. /);
  assert.ok(first.err.includes(first.pending));
  await secondRunSignsNothing(first, at);
});

test("an error status after the payment, and an answer that is cut off: the next run signs nothing", { skip }, async () => {
  for (const [path, says] of [["boom", /^HTTP 500\. The wallet may have paid\. /], ["cut", /^No answer\. .*The wallet may have paid\. /]] as const) {
    const at = join(root, path);
    const first = await runProgram({ at, path: `/v2/${path}` });
    assert.match(first.err, says);
    assert.equal(first.exit, 1);
    await secondRunSignsNothing(first, at);
  }
});

test("kill -9 while the paid answer is awaited: the next run signs nothing", { skip }, async () => {
  const at = join(root, "killed");
  const first = await runProgram({ at, killWhenPaid: true, seller: async (_u, paid, next) => { const res = await next(); if (paid) await later(30_000); return res; } });
  assert.equal(first.exit, null);
  await secondRunSignsNothing(first, at);
});

test("a paid answer that comes slowly, past the first time limit, is read to its end", { skip }, async () => {
  const parts = ["{", '"ok"', ":", "true", "}"];
  const r = await runProgram({
    edit: [["timeout=120)", "timeout=1)"]],
    seller: async (_u, paid, next) => {
      const res = await next();
      if (!paid) return res;
      let n = 0;
      return new Response(new ReadableStream({ pull: async (c) => { await later(500); if (n < parts.length) c.enqueue(Buffer.from(parts[n++]!)); else c.close(); } }), { headers: res.headers });
    },
  });
  assert.deepEqual([r.out, r.exit, r.signatures, r.payments, r.left], ['{"ok":true}\n', 0, 1, 1, false], r.err);
  assert.match(PROGRAM, /asyncio\.wait\(\{call\}, timeout=120\)[\s\S]*asyncio\.wait_for\(call, 600\)/);
  assert.match(PROGRAM, /AsyncClient\(transport=transport, timeout=600\)/);
});

test("a note that is empty, damaged, for another URL or a folder stops the run, and one that cannot be written too", { skip }, async () => {
  const at = join(root, "left");
  for (const text of ["", "{", JSON.stringify({ url: "https://other.example/x", accepts: [] })]) {
    writeFileSync(`${at}.py.pending`, text);
    const r = await runProgram({ at });
    assert.match(r.err, EARLIER);
    assert.deepEqual([r.signatures, r.payments, r.exit, readFileSync(r.pending, "utf8")], [0, 0, 1, text]);
  }
  rmSync(`${at}.py.pending`);
  mkdirSync(`${at}.py.pending`);
  const folder = await runProgram({ at });
  assert.match(folder.err, EARLIER);
  assert.equal(folder.signatures, 0);

  const dir = join(root, "read-only");
  mkdirSync(dir);
  writeFileSync(join(dir, "buy.py"), "");
  chmodSync(dir, 0o555);
  try {
    const r = await runProgram({ at: join(dir, "buy") });
    assert.match(r.err, /^Refused\. .*Permission denied: .*buy\.py\.pending/);
    assert.deepEqual([r.w.seen.authorizations.length, r.asked.length, r.exit, r.left], [0, 1, 1, false]);
  } finally {
    chmodSync(dir, 0o755);
  }
});

test("two runs at once: one signs and the other is refused", { skip }, async () => {
  const at = join(root, "twins");
  let asked = 0;
  let both = () => {};
  const bothAsked = new Promise<void>((r) => (both = r));
  const setup: Setup = {
    at,
    presign: async () => { if (++asked === 2) both(); await bothAsked; return allow(); },
    seller: async (_u, paid, next) => { const res = await next(); if (paid) await later(2_000); return res; },
  };
  const [a, b] = await Promise.all([runProgram(setup), runProgram(setup)]);
  const [won, lost] = a!.exit === 0 ? [a!, b!] : [b!, a!];
  assert.deepEqual([won.exit, won.payments, lost.exit, lost.payments], [0, 1, 1, 0], won.err + lost.err);
  assert.match(lost.err, /^Refused\. .*File exists: .*twins\.py\.pending/);
  assert.equal(readFileSync(`${at}.sig`, "utf8").trim().split("\n").length, 1);
  assert.equal(existsSync(won.pending), false);
});

test("a note that is deleted during the wait does not lose the paid answer", { skip }, async () => {
  const at = join(root, "deleted");
  const r = await runProgram({ at, seller: async (_u, paid, next) => { const res = await next(); if (paid) rmSync(`${at}.py.pending`); return res; } });
  assert.deepEqual([JSON.parse(r.out).ok, r.exit, r.payments], [true, 0, 1], r.err);
});

const TEXT = '{"city":"東京 ☀"}';
const inJapanese: Setup["seller"] = async (_u, paid, next) => {
  const res = await next();
  return paid ? new Response(TEXT, { headers: res.headers }) : res;
};

test("a paid answer the screen cannot show is saved and printed as its bytes, and the next run buys again", { skip }, async () => {
  const at = join(root, "ascii");
  for (const signatures of [1, 2]) {
    const r = await runProgram({ at, seller: inJapanese, env: { PYTHONIOENCODING: "ascii" } });
    assert.deepEqual([r.exit, r.err, r.out, r.left], [0, "", `${TEXT}\n`, false]);
    assert.equal(readFileSync(r.saved, "utf8"), TEXT);
    assert.deepEqual([r.signatures, r.payments], [signatures, 1]);
    rmSync(r.saved);
  }
});

test("a paid answer is saved when there is nowhere to print it", { skip }, async () => {
  for (const stdout of ["closed", "gone"] as const) {
    const r = await runProgram({ at: join(root, stdout), seller: inJapanese, stdout });
    assert.deepEqual([r.signatures, r.payments, r.left, readFileSync(r.saved, "utf8")], [1, 1, false, TEXT], r.err);
    assert.notEqual(r.exit, 0, stdout);
    assert.match(r.err, stdout === "closed" ? /^No answer\. AttributeError\((?!.*may have paid)/ : /BrokenPipeError/);
  }
});

test("an answer that cannot be saved keeps the note", { skip }, async () => {
  const at = join(root, "unsaved");
  mkdirSync(`${at}.py.answer`);
  const first = await runProgram({ at });
  assert.match(first.err, /^No answer\. IsADirectoryError.*The wallet may have paid\. /);
  rmSync(first.saved, { recursive: true });
  await secondRunSignsNothing(first, at);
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
  assert.match(r.err, /^HTTP 402\. The wallet may have paid\./m);
  assert.equal(r.left, true);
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
  const edit: [string, string][] = [["timeout=600)", "timeout=600, follow_redirects=True)"]];
  const stopped = await runProgram({ seller, edit, record: (url) => ({ verdict: url === elsewhere ? "BLOCK" : "ALLOW" }) });
  assert.deepEqual([stopped.signatures, stopped.payments, stopped.asked.map((a) => a.body.url)], [0, 0, [elsewhere]], stopped.err);
  const asWritten = await runProgram({ seller });
  assert.deepEqual([asWritten.signatures, asWritten.payments, asWritten.asked.length], [0, 0, 0]);
});

test("the page carries the program that was run, the version that was run, and stays short", () => {
  assert.equal(createHash("sha256").update(PROGRAM).digest("hex"), TESTED_SHA256, "run this file where uv is installed, then set TESTED_SHA256");
  assert.deepEqual([...PAGE.matchAll(/==(\d+\.\d+\.\d+)/g)].map((x) => x[1]), [PYTHON_X402_VERSION, PYTHON_X402_VERSION]);
  // 1,200 から 1,600 へ（2026-12-30）: 払った結果の分からない回の後に、もう一度払わないための行の分。
  assert.ok(PAGE.length / 3.3 <= 1600, String(PAGE.length / 3.3));
  const prose = PAGE.replace(/```[\s\S]*?```/g, "");
  assert.doesNotMatch(prose, /—|;|\b(?:we|our|us)\b/i);
  assert.doesNotMatch(prose, /pip install vet402|python-sdk/);
  assert.match(prose, /`x402` refuses above 1 USDC until you call `set_spend_controls`/);
  for (const word of ["ALLOW", "WARN", "BLOCK", "NO RECORD", "NOT CHECKED", "Solana", "`requests`", "`buy.py.pending`"]) assert.ok(prose.includes(word), word);
});
