// /docs/sdk-program.md の、そのまま動くプログラム（2026-12-29）。頁に載る文字列を取り出し、頁が名指しする版の @vet402/sdk（packages/sdk）で、
// 別の process として動かす。店・確認役・鎖は公式の x402 の部品（tests/_official-x402-seller.mjs）。外へは何も出ない。
// 変える所は、並んで走る試験とぶつからない番号の port だけ（上限の試験は maxUsd も）。
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import type * as Sdk from "@vet402/sdk";
import { SAFE_PAY_ACROSS_PROCESSES, FETCH_WRAPPER, PAY_FUNCTION } from "@/lib/docs/safe-pay-page-text";
import { renderSdkMarkdown, SDK_PAGE_EXAMPLE } from "@/lib/front-door/sdk-page";
import { renderSdkProgramMarkdown, RESULT_FACTS } from "@/lib/front-door/sdk-program-page";
import { linkModules, loadSdk, SDK_DIR, SDK_TYPES } from "./helpers/released-sdk";
import { createOfficialWorld, relayWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const PAGE = renderSdkProgramMarkdown();
const PROGRAM = /```ts\n([\s\S]*?)\n```/.exec(PAGE)![1]!;
const URL_IN_PROGRAM = "https://api.example.com/v1/quote";
const root = mkdtempSync(join(tmpdir(), "sdk-program-"));
let sdk: typeof Sdk;
let port = 0;
before(async () => {
  sdk = await loadSdk();
  linkModules(root);
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => probe.once("listening", r));
  port = (probe.address() as { port: number }).port;
  await new Promise((r) => probe.close(r));
});
after(() => rmSync(root, { recursive: true, force: true }));

function swap(code: string, from: string, to: string): string {
  assert.equal(code.split(from).length, 2, `the program has "${from}" once`);
  return code.replace(from, to);
}

type Run = { code: number | null; signal: string | null; out: string; err: string };
type Setup = { world?: Any; path?: string; maxUsd?: string; answer?: (url: URL, paid: boolean, next: () => Promise<Response>) => Promise<Response> };

/** 1 つの店と、1 台の機械（home）。run は毎回、別のフォルダから起動する。 */
async function machine(o: Setup = {}) {
  const w: Any = createOfficialWorld(o.world ?? {});
  const paidUrl = `${SELLER}${o.path ?? "/v2/quote"}`;
  const real = w.fetch;
  w.fetch = async (input: Any, init: Any) => {
    // 頁の URL は、この店が答える。
    const target = String(input) === URL_IN_PROGRAM ? paidUrl : String(input);
    const next = () => real(target, init);
    return o.answer ? o.answer(new URL(target), new Headers(init?.headers).has("payment-signature"), next) : next();
  };
  const relay = await relayWorld(w);
  const home = mkdtempSync(join(root, "home-"));
  let code = swap(PROGRAM, "14021", String(port));
  if (o.maxUsd) code = swap(code, "const maxUsd = 0.05;", `const maxUsd = ${o.maxUsd};`);
  writeFileSync(join(home, "buy.mts"), code);
  const children: ChildProcess[] = [];
  let runs = 0;
  const run = (preload?: string, key: string = w.buyerKey): Promise<Run> => {
    const cwd = join(root, `cwd-${home.slice(-6)}-${++runs}`);
    mkdirSync(cwd);
    const imports = [pathToFileURL(createRequire(resolve("package.json")).resolve("tsx")).href, pathToFileURL(resolve("tests/_relay-fetch.mjs")).href, ...(preload ? [`data:text/javascript,${encodeURIComponent(preload)}`] : [])];
    const child = spawn(process.execPath, [...imports.flatMap((i) => ["--import", i]), join(home, "buy.mts")], {
      cwd,
      env: { PATH: process.env.PATH, TMPDIR: tmpdir(), HOME: home, USERPROFILE: home, WORLD_RELAY: relay.url, BUYER_PRIVATE_KEY: key } as unknown as NodeJS.ProcessEnv,
    });
    children.push(child);
    const got = { out: "", err: "" };
    child.stdout!.on("data", (d) => (got.out += d));
    child.stderr!.on("data", (d) => (got.err += d));
    return new Promise((r) => child.once("close", (exit, signal) => r({ code: exit, signal, ...got })));
  };
  const edit = (from: string, to: string) => writeFileSync(join(home, "buy.mts"), (code = swap(code, from, to)));
  const saved = () => (existsSync(join(home, "x402-jobs")) ? readdirSync(join(home, "x402-jobs")).filter((n) => n.endsWith(".answer")) : []);
  return { w, run, edit, saved, children, close: () => relay.close() };
}

test("pays, saves the answer, and prints the saved answer on the next run without a call", async () => {
  const m = await machine();
  const first = await m.run();
  assert.equal(first.code, 0, first.err);
  assert.equal(JSON.parse(first.out).ok, true);
  assert.equal(m.w.moved(), PRICE);
  assert.match(m.saved().join(), /^quote-1234\.[0-9a-f]{16}\.answer$/);
  const calls = m.w.seen.seller.length + m.w.seen.api.length;
  const second = await m.run();
  assert.deepEqual([second.code, second.out, m.w.moved()], [0, first.out, PRICE]);
  assert.equal(m.w.seen.seller.length + m.w.seen.api.length, calls);
  assert.deepEqual(m.w.seen.egress, []);
  await m.close();
});

test("killed after the payment and before the save: the next run does not pay", async () => {
  const atSave = 'import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; fs.renameSync = () => process.kill(process.pid, "SIGKILL"); syncBuiltinESMExports();';
  for (const when of ["before the answer arrives", "while safePay finishes", "at the save"]) {
    const m: Any = await machine({
      answer: async (url, paid, next) => {
        const res = await next();
        const now = when === "before the answer arrives" ? paid : when === "while safePay finishes" && url.pathname.endsWith("/payments/x402");
        const child = m.children[0] as ChildProcess;
        if (!now || child.exitCode !== null || child.signalCode !== null) return res;
        const gone = new Promise((r) => child.once("exit", r));
        child.kill("SIGKILL");
        await gone;
        return res;
      },
    });
    const killed = await m.run(when === "at the save" ? atSave : undefined);
    assert.deepEqual([killed.signal, m.w.moved(), m.saved()], ["SIGKILL", PRICE, []], `${when} ${killed.err}`);
    const next = await m.run();
    assert.equal(next.code, 1, when);
    assert.match(next.err, /^already_paid paid \[ 'journal_authorization_used' \] \{[\s\S]*nonce: '0x[0-9a-f]{64}'/, when);
    assert.deepEqual([m.w.moved(), m.saved()], [PRICE, []], when);
    // 取引の番号は safePay が終わる時に書かれる。その前に止まると null で、頁は財布の送金の一覧から探すと言う。
    assert.equal(/txHash: null/.test(next.err), when !== "at the save", when);
    // 財布を替えても、同じ名前の仕事には払わない。
    const other = await m.run(undefined, `0x${"42".repeat(32)}`);
    assert.match(other.err, /^already_paid paid /m, when);
    assert.equal(m.w.seen.authorizations.length, 1, when);
    await m.close();
  }
});

test("two runs at once: one pays", async () => {
  let open = () => {};
  const oneEnded = new Promise<void>((r) => (open = r));
  const m = await machine({
    // 1 つが終わるまで、支払いの答えを待たせる。両方が払うなら、待つ間に両方が払う。
    answer: async (_url, paid, next) => {
      const res = await next();
      if (paid) await Promise.race([oneEnded, new Promise((r) => setTimeout(r, 5_000))]);
      return res;
    },
  });
  const both = await Promise.all([m.run(), m.run()].map((p) => p.finally(open)));
  assert.equal(m.w.moved(), PRICE);
  assert.deepEqual(both.map((r) => r.code).sort(), [0, 1]);
  assert.match(both.find((r) => r.code === 1)!.err, /EADDRINUSE/);
  assert.equal(JSON.parse(both.find((r) => r.code === 0)!.out).ok, true);
  await m.close();
});

const noRecord = (hostKnown: boolean): Setup["answer"] => async (url, _paid, next) =>
  url.pathname.endsWith("/resolve") ? Response.json({ resource: null, endpoint: null })
  : url.pathname.endsWith("/decision") ? Response.json({ error: "not_found", host_known: hostKnown }, { status: 404 })
  : next();
const sellerSays = (status: number): Setup["answer"] => async (url, _paid, next) => (url.origin === SELLER ? new Response("no", { status }) : next());

test("no signature on a price above maxUsd, WARN, BLOCK, no record, no reading, or a seller error", async () => {
  const cases: [string, Setup, RegExp][] = [
    ["price above maxUsd", { maxUsd: "0.005" }, /^refused not_paid \[[^\]]*price_above_ceiling/],
    ["price above the last delivered purchase", { world: { verifiedAmount: "9999" } }, /^refused not_paid \[[^\]]*price_above_declared/],
    ["WARN", { world: { verdict: "WARN" } }, /^refused not_paid [\s\S]*recommendation: 'WARN'/],
    ["BLOCK", { world: { verdict: "BLOCK" } }, /^refused not_paid [\s\S]*recommendation: 'BLOCK'/],
    ["no record, host unknown", { answer: noRecord(false) }, /^refused not_paid /m],
    ["no record, host known", { answer: noRecord(true) }, /^refused not_paid /m],
    ["not checked", { answer: async (u, _p, next) => (u.hostname === "vet402.com" ? new Response("{}", { status: 500 }) : next()) }, /^degraded not_paid /m],
    ["seller 404", { answer: sellerSays(404) }, /^refused not_paid \[ 'no_payment_request'/m],
    ["seller 500", { answer: sellerSays(500) }, /^refused not_paid \[ 'no_payment_request'/m],
  ];
  for (const [name, setup, says] of cases) {
    const m = await machine(setup);
    const r = await m.run();
    assert.equal(r.code, 1, name);
    assert.match(r.err, says, name);
    assert.deepEqual([m.w.seen.authorizations.length, m.w.moved(), m.saved(), r.out], [0, 0n, [], ""], name);
    await m.close();
  }
});

test("a paid call answered with 500 or cut off: exit 1 with the transaction, nothing saved, and the next run does not pay", async () => {
  for (const path of ["/v2/boom", "/v2/cut"]) {
    const m = await machine({ path });
    const r = await m.run();
    assert.equal(r.code, 1, path);
    assert.match(r.err, /^failed paid \[[\s\S]*txHash: '0x[0-9a-f]{64}'/, path);
    assert.match((await m.run()).err, /^already_paid paid \[[\s\S]*txHash: '0x[0-9a-f]{64}'/, path);
    assert.deepEqual([m.w.moved(), m.saved()], [PRICE, []], path);
    await m.close();
  }
});

test("a paid answer that is empty, and a free answer that is cut: exit 1, nothing saved, and no second payment", async () => {
  for (const path of ["/v2/empty", "/v2/blank", "/v2/s204"]) {
    const m = await machine({ path });
    const r = await m.run();
    assert.equal(r.code, 1, path);
    assert.match(r.err, /^paid paid \[[^\]]*'answer_empty'[\s\S]*txHash: '0x[0-9a-f]{64}'/, path);
    assert.match((await m.run()).err, /^already_paid paid /, path);
    assert.deepEqual([m.w.moved(), m.saved()], [PRICE, []], path);
    await m.close();
  }
  const cut = () => {
    let n = 0;
    return new Response(new ReadableStream({
      pull: (c) => (n++ === 0 ? c.enqueue(new TextEncoder().encode('{"rows":[1,2')) : new Promise<void>((done) => setTimeout(() => (c.error(new TypeError("cut")), done()), 100))),
    }));
  };
  const m = await machine({ answer: async (url, _paid, next) => (url.origin === SELLER ? cut() : next()) });
  const r = await m.run();
  assert.match(r.err, /^no_payment_required not_paid \[ 'answer_incomplete'/);
  assert.deepEqual([r.code, r.out, m.saved()], [1, "", []]);
  await m.close();
});

test("a POST with a body is paid as sent, and the same job with another body does not print the saved answer", async () => {
  const m = await machine();
  m.edit("const init: RequestInit = {};", 'const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "x" }) };');
  const first = await m.run();
  assert.deepEqual([first.code, JSON.parse(first.out).method, JSON.parse(first.out).got], [0, "POST", '{"q":"x"}']);
  m.edit('{ q: "x" }) };', '{ q: "y" }) };');
  const other = await m.run();
  assert.deepEqual([other.code, other.out, m.w.moved()], [1, "", PRICE]);
  assert.match(other.err, /^already_paid paid /);
  m.edit('"quote-1234"', '"a/b"');
  assert.match((await m.run()).err, /job: use a-z, 0-9 and -/);
  assert.equal(m.w.seen.authorizations.length, 1);
  await m.close();
});

test("the program type-checks as written, on the published types", () => {
  const file = resolve("tests/__sdk_program.mts");
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, types: ["node"], paths: SDK_TYPES };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = (f) => (f === file ? PROGRAM : readFile(f));
  host.fileExists = (f) => f === file || fileExists(f);
  host.getSourceFile = (f, v, ...rest) => (f === file ? ts.createSourceFile(f, PROGRAM, v) : getSourceFile(f, v, ...rest));
  const program = ts.createProgram([file], options, host);
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")), []);
  assert.ok(program.getSourceFiles().some((f) => f.fileName.startsWith(join(SDK_DIR, "dist/"))));
  const version = JSON.parse(readFileSync(join(SDK_DIR, "package.json"), "utf8")).version as string;
  assert.deepEqual([...PAGE.matchAll(/@vet402\/sdk@(\d+\.\d+\.\d+)/g)].map((x) => x[1]), [version]);
});

test("the result facts hold in the published package", async () => {
  const [response, previous, wallet, missing] = RESULT_FACTS;
  assert.equal(RESULT_FACTS.length, 4);
  const w: Any = createOfficialWorld();
  const rows = new Map<string, Any>();
  const paymentJournal = { get: (k: string) => rows.get(k) ?? null, put: (k: string, v: Any) => void rows.set(k, v) };
  const opts = { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off" as const, idempotencyKey: "job", paymentJournal };
  const paid = await sdk.safePay(`${SELLER}/v2/quote`, undefined, opts);
  assert.ok(paid.response instanceof Response && paid.previousPayment === null);
  await paid.response.text();
  await assert.rejects(paid.response.text(), TypeError);
  assert.match(response!, /Response or null\. Read its body one time/);
  // ほかの財布で同じ名前。
  const other: Any = createOfficialWorld().buyer;
  const held = await sdk.safePay(`${SELLER}/v2/quote`, undefined, { ...opts, account: other });
  assert.deepEqual([held.status, held.response, held.previousPayment?.payer, w.seen.authorizations.length], ["already_paid", null, w.buyer.address, 1]);
  assert.match(wallet!, /another wallet and the same idempotencyKey.*previousPayment\.payer is the wallet of that payment/);
  const named = /with (.*)\.$/.exec(previous!)![1]!.replace(/\([^)]*\)/g, "").split(/, | and /).map((s) => s.trim()).sort();
  assert.deepEqual(named, Object.keys(held.previousPayment!).sort());
  // 404 と 2xx。
  const says = (status: number) => (async (i: Any, init: Any) => (String(i?.url ?? i).startsWith(SELLER) ? new Response("x", { status }) : w.fetch(i, init))) as typeof fetch;
  const at = async (status: number) => {
    const r = await sdk.safePay(`${SELLER}/v2/quote`, undefined, { ...opts, idempotencyKey: `s${status}`, fetch: says(status) });
    return [r.status, r.paymentState, r.reasonCodes.includes("no_payment_request")];
  };
  for (const status of [404, 500]) assert.deepEqual(await at(status), ["refused", "not_paid", true]);
  assert.deepEqual(await at(200), ["no_payment_required", "not_paid", false]);
  assert.match(missing!, /^A 404, .*refused with no_payment_request and not_paid\. no_payment_required needs a 2xx/);
});

test("the journal path in each example is absolute, and /docs/sdk.md names the program", () => {
  for (const text of [SDK_PAGE_EXAMPLE, PAY_FUNCTION, FETCH_WRAPPER, SAFE_PAY_ACROSS_PROCESSES, readFileSync("packages/sdk/README.md", "utf8")]) {
    const paths = [...text.matchAll(/createFilePaymentJournal\("([^"]*)"\)/g)].map((x) => x[1]!);
    assert.ok(paths.length > 0 && paths.every((p) => p.startsWith("/")), paths.join());
  }
  assert.ok(renderSdkMarkdown().includes("https://vet402.com/docs/sdk-program.md"));
  assert.ok(PAGE.length / 3.3 <= 1400, String(PAGE.length / 3.3));
  assert.doesNotMatch(PAGE.replace(/```[\s\S]*?```/g, ""), /—|;|\b(?:we|our|us)\b/i);
});
