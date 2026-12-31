// 入口の presign の 1 本と、/docs/safe-pay の包み方・選べる欄・1 日の上限・GET と POST を、本物の口と頁が名指しする版の @vet402/sdk で確かめる。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, test } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import type * as Sdk from "@vet402/sdk";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import { compareAccepts, parsePresignBody } from "@/lib/api/presign-handler";
import * as D from "@/lib/docs/safe-pay-details";
import { SAFE_PAY_RULES } from "@/lib/docs/safe-pay-page-text";
import { PRESIGN_CURL, renderEntryMarkdown } from "@/lib/front-door/entry";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { loadSdk, SDK_DIR, SDK_TYPES } from "./helpers/released-sdk";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
let sdk: typeof Sdk;
before(async () => {
  sdk = await loadSdk();
});
const memory = () => {
  const rows = new Map<string, Any>();
  return { get: async (k: string) => rows.get(k) ?? null, put: async (k: string, v: Any) => void rows.set(k, structuredClone(v)) };
};

test("入口の presign の 1 本: 売り手の 402 に何が書いてあっても、sh は本文をそのまま渡し、口が読む", () => {
  assert.ok(renderEntryMarkdown().includes(`\n${PRESIGN_CURL}\n`));
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const payTo = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
  const dir = mkdtempSync(join(tmpdir(), "vet402-sh-"));
  try {
    for (const description of ["plain", "it's here", "'$(touch ran)'", '`touch ran` "$HOME"']) {
      const challenge = { x402Version: 2, resource: { url: "https://a.example/q", description }, accepts: [{ scheme: "exact", network: "eip155:8453", amount: "7000", asset: usdc, payTo, maxTimeoutSeconds: 60 }] };
      const line = PRESIGN_CURL.replace("<the URL you will pay>", "https://a.example/q?a=it%27s").replace("<PAYMENT-REQUIRED header value>", Buffer.from(JSON.stringify(challenge)).toString("base64"));
      const body = execFileSync("/bin/sh", ["-c", `curl() { for a; do last=$a; done; printf %s "$last"; }; ${line}`], { cwd: dir }).toString();
      assert.throws(() => readFileSync(join(dir, "ran")));
      assert.deepEqual(parsePresignBody(body), { ok: true, challenge, url: "https://a.example/q?a=it%27s", method: "GET" });
      const terms = (amount: string) => ({ recommendation: "ALLOW", verified_terms: { network: "eip155:8453", pay_to: payTo, asset: usdc, amount, decimals: 6, scheme: "exact", protocol: "x402" } }) as Any;
      // 「A lower amount passes」: 記録の額以下なら合い、上なら合わない。
      for (const [amount, fits] of [["8000", true], ["7000", true], ["6999", false]] as const) assert.equal(compareAccepts(challenge.accepts, terms(amount))[0]!.terms_match, fits, amount);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const text of [renderEntryMarkdown(), renderSdkMarkdown()]) assert.match(text, /\(a lower amount passes\)/);
  assert.match(readFileSync("public/llms.txt", "utf8"), /match verified_terms \(a lower amount passes\)/);
});

test("同じ名前の 2 回目は、本文や URL が変わっても署名しない", async () => {
  const note = D.REPEAT_NOTES.join("\n");
  assert.match(note, /another URL or body under the same key answers already_paid or authorization_pending and signs nothing\./);
  for (const [chainDown, status] of [[false, "already_paid"], [true, "authorization_pending"]] as const)
    for (const path of ["/v2/quote", "/v2/drop"]) {
      const w: Any = createOfficialWorld();
      const options = { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off" as const, chainCheckMs: 50, idempotencyKey: `changed ${path} ${status}`, paymentJournal: memory() };
      w.chain.down = chainDown;
      await sdk.safePay(`${SELLER}${path}`, { method: "POST", body: '{"q":1}' }, options);
      for (const [url, init] of [[`${SELLER}${path}`, { method: "POST", body: '{"q":2}' }], [`${SELLER}/v2/other`, undefined]] as const)
        assert.equal((await sdk.safePay(url, init, options)).status, status, `${path} ${url}`);
      assert.equal(w.moved(), PRICE);
    }
});

test("GET と POST は別の掲載。safePay は呼ぶ method の方を聞き、記録が無ければ払わない", async () => {
  assert.match(SAFE_PAY_RULES[0]!, /the method of your call \(GET when init names none\)\. GET and POST are separate listings/);
  for (const [init, method, moved] of [[undefined, "GET", PRICE], [{ method: "POST", body: "{}" }, "POST", 0n]] as const) {
    const w: Any = createOfficialWorld();
    const asked: string[] = [];
    let last = "";
    const doFetch = async (i: Any, x: Any) => {
      const url = new URL(String(i?.url ?? i));
      if (url.pathname.endsWith("/resolve")) asked.push((last = url.searchParams.get("method")!));
      // GET の掲載だけがある売り手。
      if (last === "POST" && url.pathname.endsWith("/resolve")) return Response.json({ resource: null, endpoint: null, endpoints: [] });
      if (last === "POST" && url.pathname.endsWith("/decision")) return Response.json({ error: "not_found", host_known: true }, { status: 404 });
      return w.fetch(i, x);
    };
    await sdk.safePay(`${SELLER}/v2/echo`, init, { account: w.buyer, maxUsd: 0.05, fetch: doFetch as Any, fallback: "off" });
    assert.deepEqual([[...new Set(asked)], w.moved()], [[method], moved]);
  }
});

test("1 日の上限: 頁の書き方のとおりに置くと、越える支払いは署名しない。ファイルが無い時も止まる", async () => {
  const note = D.OPTIONS_NOTES[0]!;
  const rules = /\{"version".*?\}\}/.exec(note)![0].replace(/"maxPerDayUsd":5/, '"maxPerDayUsd":0.02');
  const code = /createFileSpendLedger\((\{.*?\})\)/.exec(note)![1]!;
  const dir = mkdtempSync(join(tmpdir(), "vet402-day-"));
  const options = JSON.parse(code.replace(/(\w+):/g, '"$1":').replaceAll("/home/me/", `${dir}/`)) as Any;
  try {
    const w: Any = createOfficialWorld();
    const buy = (n: number) => sdk.safePay(`${SELLER}/v2/q${n}`, undefined, { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off", spendLedger: sdk.createFileSpendLedger(options) });
    const none = await buy(0);
    assert.deepEqual([none.status, none.paymentState, w.moved()], ["refused", "not_paid", 0n]);
    writeFileSync(options.rulesPath, rules, { mode: 0o600 });
    const seen = [];
    for (const n of [1, 2, 3]) seen.push(await buy(n));
    assert.deepEqual(seen.map((r) => r.status), ["paid", "paid", "refused"]);
    assert.ok(seen[2]!.reasonCodes.includes("spend_rule_refused") && note.includes("spend_rule_refused"));
    assert.equal(w.moved(), 2n * PRICE);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("欄の表は、頁が名指しする版の型の欄と同じ。古い記録を断る欄は無い", async () => {
  const file = resolve("tests/__safe_pay_options.ts");
  const code = 'import type { SafePayOptions } from "@vet402/sdk"; export type T = SafePayOptions;';
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [], paths: SDK_TYPES };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (f) => f === file || fileExists(f);
  host.readFile = (f) => (f === file ? code : readFile(f));
  host.getSourceFile = (f, v, ...rest) => (f === file ? ts.createSourceFile(f, code, v) : getSourceFile(f, v, ...rest));
  const program = ts.createProgram([file], options, host);
  const checker = program.getTypeChecker();
  const alias = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)!)!)[0]!;
  const real = checker.getDeclaredTypeOfSymbol(alias).getProperties().map((p) => p.name);
  // ほかの vet402 の package が使う欄。頁に説明は載せない。
  const inner = ["holdUntilAcknowledged", "journalScope", "jobKeys", "quotedAccept", "findBuy", "callStart", "repeatOfRowId"];
  const listed = D.SAFE_PAY_OPTIONS.rows.flatMap((r) => r[0]!.replace(/\([^)]*\)/g, "").split(",").map((s) => s.trim()));
  assert.deepEqual([...listed, ...inner].sort(), real.sort());
  assert.match(D.OPTIONS_NOTES[1]!, /^No option sets the oldest record you accept\./);
  const cells = D.SAFE_PAY_OPTIONS.rows.map((r) => r[0]).join("\n");
  assert.ok(cells.includes(`maxAttempts (${sdk.DEFAULT_SAFE_PAY_MAX_ATTEMPTS})`) && cells.includes(`checkTimeoutMs (${sdk.DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS})`));
  assert.ok((await renderDocsMarkdown("safe-pay")).includes(D.OPTIONS_NOTES[0]!));
});

test("@x402/core と @solana/web3.js を入れなくても safePay は動く", async () => {
  const root = mkdtempSync(join(tmpdir(), "vet402-peer-"));
  try {
    const home = join(root, "node_modules/@vet402/sdk");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(root, "node_modules/@x402"));
    for (const part of ["dist", "package.json"]) cpSync(join(SDK_DIR, part), join(home, part), { recursive: true });
    for (const name of ["viem", "@x402/evm"]) symlinkSync(resolve("node_modules", name), join(root, "node_modules", name));
    writeFileSync(join(root, "probe.mjs"), 'export const missing = async (n) => import(n).then(() => "found", (e) => e.code);');
    const { missing } = await import(pathToFileURL(join(root, "probe.mjs")).href);
    for (const name of ["@x402/core", "@solana/web3.js"]) assert.equal(await missing(name), "ERR_MODULE_NOT_FOUND", name);
    const alone = (await import(pathToFileURL(join(home, "dist/index.js")).href)) as typeof Sdk;
    const w: Any = createOfficialWorld();
    assert.equal((await alone.safePay(`${SELLER}/v2/quote`, undefined, { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off" })).status, "paid");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("空の答えも status は paid で、answer_empty が付く。2 つの頁が同じ事を言う", async () => {
  const w: Any = createOfficialWorld();
  const r = await sdk.safePay(`${SELLER}/v2/s204`, undefined, { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off" });
  assert.deepEqual([r.status, r.reasonCodes.includes("answer_empty")], ["paid", true]);
  assert.match(renderSdkMarkdown(), /`paid` means the money moved and a 2xx answer came\.[\s\S]*and empty on `paid` \(`answer_empty`\)\./);
  assert.match(D.STATUS_AND_MONEY.rows[0]![2]!, /answer_empty when it had no content/);
});

test("safe-pay.md は 20,217 字以内", async () => {
  const md = await renderDocsMarkdown("safe-pay");
  assert.ok(md.length <= 20_217, `${md.length}`);
});

test("同じ仕事を同時に 2 回呼ぶ: 記録の入れ物を 1 つだけ作れば払うのは 1 回。呼ぶたびに作ると 2 回。例は 1 つだけ作る", async () => {
  for (const shared of [true, false]) {
    const w: Any = createOfficialWorld();
    const dir = mkdtempSync(join(tmpdir(), "vet402-once-"));
    try {
      const one = sdk.createFilePaymentJournal(dir);
      const call = () =>
        sdk.safePay(`${SELLER}/v2/quote`, undefined, { account: w.buyer, maxUsd: 0.05, fetch: w.fetch, fallback: "off", idempotencyKey: `at once ${shared}`, paymentJournal: shared ? one : sdk.createFilePaymentJournal(dir) });
      await Promise.all([call(), call()]);
      assert.equal(w.moved(), shared ? PRICE : 2n * PRICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const pages = [renderSdkMarkdown(), await renderDocsMarkdown("safe-pay")];
  for (const text of pages) {
    assert.match(text, /^const paymentJournal = createFilePaymentJournal\(/m);
    assert.doesNotMatch(text, /paymentJournal: *createFilePaymentJournal\(/);
  }
  assert.match(pages[1]!, /if both use one paymentJournal object\. Create it once\./);
});
