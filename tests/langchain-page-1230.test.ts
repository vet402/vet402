// /docs/langchain の道具と /docs/langchain-test.md の試験（2026-12-30）。頁に載る文字列を取り出し、公開中の @vet402/sdk の、頁が名指しする版（packages/sdk。npm に出した物と同じ）で動かす。
// @langchain/core はこのリポに無いので、道具を包む tool() だけを同じ形の小さい物に替える。外へは何も出ない。
// 本物の langchain で動かした文字と同じかは TESTED_SHA256 で見る。
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import type * as Sdk from "@vet402/sdk";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import { LANGCHAIN_AGENT, LANGCHAIN_BEFORE_USE, LANGCHAIN_INSTALL, LANGCHAIN_RESULTS, LANGCHAIN_TEST, LANGCHAIN_TOOL } from "@/lib/docs/langchain-page-text";
import { MEMORY_JOURNAL_NOTE, OPTIONS_NOTES, REASON_CODES } from "@/lib/docs/safe-pay-details";
import { linkModules, loadSdk, SDK_DIR } from "./helpers/released-sdk";
import { createOfficialWorld, SELLER } from "./_official-x402-seller.mjs";

/**
 * 3 つのコードを変えたら、使い捨てのフォルダで次を通してから、出た値に替える。
 *   npm init -y && npm pkg set type=module && <LANGCHAIN_INSTALL> && npm i -D typescript @types/node
 *   頁から pay-tool.ts・agent.ts・pay-tool.test.ts を取り出し、npx tsx --test pay-tool.test.ts と
 *   npx tsc --noEmit --strict --skipLibCheck --target es2022 --module nodenext --types node を通す。
 *   agent.ts は、model の行だけを @langchain/core/testing の fakeModel に替えて動かし、taskId が道具まで届く事も見る。
 */
const TESTED_SHA256 = "02c5c99a40d73d99c56fe697e20bb6e5485fde95f7279e78bdc5392d0598c6bf";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const PRICE = 10_000n;
const root = mkdtempSync(join(tmpdir(), "langchain-page-"));
let sdk: typeof Sdk;
let copies = 0;

/** 頁の道具を、新しいフォルダから読む。読むたびに、起動し直した process と同じく記憶が無い。 */
async function loadTool(): Promise<Any> {
  const dir = join(root, `app-${++copies}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "pay-tool.ts"), LANGCHAIN_TOOL);
  return (await import(pathToFileURL(join(dir, "pay-tool.ts")).href)).payTool;
}

before(async () => {
  sdk = await loadSdk();
  linkModules(root);
  const modules = join(root, "node_modules");
  const core = join(modules, "@langchain", "core");
  mkdirSync(core, { recursive: true });
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(join(core, "package.json"), '{"name":"@langchain/core","type":"module","exports":{"./tools":"./tools.js"}}');
  writeFileSync(join(core, "tools.js"), "export const tool = (run, fields) => ({ ...fields, invoke: async (input, config) => run(fields.schema.parse(input), config) });");
});
after(() => rmSync(root, { recursive: true, force: true }));

const setup = async (o: { path?: string; world?: Any; options?: Any } = {}) => {
  const w: Any = createOfficialWorld(o.world ?? {});
  const dir = mkdtempSync(join(root, "jobs-"));
  const make = async () => {
    const pay = (await loadTool())({ account: w.buyer, fetch: w.fetch, maxUsd: 0.05, dir, ...o.options });
    return async (taskId: unknown, input: Any = {}) => JSON.parse(await pay.invoke({ url: `${SELLER}${o.path ?? "/v2/quote"}`, ...input }, { configurable: { taskId } }));
  };
  return { w, dir, make, call: await make() };
};

test("the code on the pages is the code that ran with the langchain packages from npm", async () => {
  const [page, testPage] = [await renderDocsMarkdown("langchain"), await renderDocsMarkdown("langchain-test")];
  const blocks = (md: string) => [...md.matchAll(/```(?:ts)?\n([\s\S]*?)\n```/g)].map((m) => m[1]!);
  assert.deepEqual(blocks(page), [LANGCHAIN_INSTALL, LANGCHAIN_TOOL, LANGCHAIN_AGENT]);
  assert.deepEqual(blocks(testPage), [LANGCHAIN_TEST]);
  assert.match(LANGCHAIN_INSTALL, new RegExp(` @vet402/sdk@${(JSON.parse(readFileSync(join(SDK_DIR, "package.json"), "utf8")).version as string).replace(/\.\d+$/, "")} `));
  assert.equal(createHash("sha256").update([LANGCHAIN_TOOL, LANGCHAIN_AGENT, LANGCHAIN_TEST].join("\0")).digest("hex"), TESTED_SHA256);
});

test("the test on the page passes as written, next to the tool", () => {
  const dir = join(root, "page-test");
  mkdirSync(dir);
  writeFileSync(join(dir, "pay-tool.ts"), LANGCHAIN_TOOL);
  writeFileSync(join(dir, "pay-tool.test.ts"), LANGCHAIN_TEST);
  const tsx = pathToFileURL(createRequire(resolve("package.json")).resolve("tsx")).href;
  // NODE_TEST_CONTEXT が残ると、子の試験は走った数を出さない。
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: tmpdir() } as unknown as NodeJS.ProcessEnv;
  const r = spawnSync(process.execPath, ["--import", tsx, "--test", "--test-reporter=tap", join(dir, "pay-tool.test.ts")], { cwd: dir, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^# pass 10$/m);
});

test("one payment for parallel calls, a repeat, a restart, and another input of the same task", async () => {
  const { w, dir, make, call } = await setup();
  const both = await Promise.all([call("t1"), call("t1")]);
  for (const a of both) assert.deepEqual([a.status, JSON.parse(a.data).ok, a.cutHere], ["answered", true, false]);
  assert.equal(w.moved(), PRICE);
  const calls = w.seen.seller.length + w.seen.api.length;
  const restarted = await make();
  assert.deepEqual(await restarted("t1"), both[0]);
  assert.equal(w.seen.seller.length + w.seen.api.length, calls, "the saved answer needs no call");
  const other = await restarted("t1", { body: '{"q":1}' });
  assert.deepEqual([other.status, other.paymentState], ["already_paid", "paid"]);
  // 頁は、答えの無い時に dir の記録から支払いを探せると言う。
  const record = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((n) => /^[0-9a-f]{64}\.json$/.test(n))!), "utf8"));
  for (const k of ["payer", "payTo", "amount", "nonce"]) assert.ok(record[k] && LANGCHAIN_RESULTS.rows.at(-1)![2]!.includes(k), k);
  assert.match(other.txHash, /^0x[0-9a-f]{64}$/);
  assert.equal(w.moved(), PRICE);
  assert.equal((await restarted("t2", { body: '{"q":1}' })).status, "answered");
  assert.equal(JSON.parse((await restarted("t2", { body: '{"q":1}' })).data).got, '{"q":1}');
  assert.equal(w.moved(), 2n * PRICE);
  assert.equal(readdirSync(dir).filter((n) => n.endsWith(".answer")).length, 2);
});

test("a saved answer that became empty is not an answer: already_paid, also after a restart, and one payment", async () => {
  const { w, dir, make, call } = await setup();
  assert.equal((await call("t")).status, "answered");
  const files = readdirSync(dir).filter((n) => n.endsWith(".answer"));
  assert.equal(files.length, 1);
  writeFileSync(join(dir, files[0]!), "");
  for (const again of [call, await make()]) {
    const got = await again("t");
    assert.deepEqual([got.status, got.paymentState], ["already_paid", "paid"]);
  }
  assert.equal(w.moved(), PRICE);
});

test("a paid answer that is cut, empty or an error: paid, and neither a repeat nor a restart pays again", async () => {
  for (const path of ["/v2/cut", "/v2/empty", "/v2/blank", "/v2/boom"]) {
    const asked: Any[] = [];
    const { w, make, call } = await setup({ path, options: { onUndelivered: (r: Any) => void asked.push(r) } });
    const first = await call("t");
    assert.equal(first.paymentState, "paid", path);
    assert.match(first.txHash, /^0x[0-9a-f]{64}$/, path);
    assert.match(first.next, /Buy nothing more/, path);
    assert.equal((await call("t")).paymentState, "paid", path);
    assert.equal((await (await make())("t")).paymentState, "paid", path);
    assert.equal(w.moved(), PRICE, path);
    if (path === "/v2/cut") assert.equal(typeof asked[0].text, "string");
  }
});

test("a payment that settles late: may_have_paid first, and the repeat does not pay again", async () => {
  const { w, call } = await setup({ path: "/v2/late", options: { chainCheckMs: 100 } });
  const first = await call("t");
  assert.deepEqual([first.status, first.paymentState], ["failed", "may_have_paid"]);
  assert.match(first.next, /may have moved/);
  assert.ok(first.reasonCodes.includes("settle_failed"));
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal((await call("t")).paymentState, "paid");
  assert.equal(w.moved(), PRICE);
});

test("a free answer that is cut is not saved as an answer", async () => {
  const cut = async () => {
    let n = 0;
    return new Response(new ReadableStream({ pull: (c) => (n++ === 0 ? c.enqueue(new TextEncoder().encode('{"rows":[')) : c.error(new TypeError("cut"))) }, { highWaterMark: 0 }));
  };
  const { dir, call } = await setup({ options: { fetch: cut } });
  assert.deepEqual([(await call("t")).status, readdirSync(dir).filter((n) => n.endsWith(".answer"))], ["no_payment_required", []]);
});

test("no taskId, a relative dir, or an http URL: nothing is signed", async () => {
  const { w, call } = await setup();
  await assert.rejects(call(undefined), /configurable\.taskId/);
  await assert.rejects(call(undefined, { taskId: "from-the-model" }), /configurable\.taskId/);
  await assert.rejects(call("t", { url: "http://seller.example/v2/quote" }), /https:\/\//);
  const payTool = await loadTool();
  assert.throws(() => payTool({ account: w.buyer, maxUsd: 0.05, dir: "jobs" }), /absolute/);
  assert.equal(w.seen.authorizations.length, 0);
});

test("a wallet short of USDC signs nothing, and a rules file is what sets a limit over 24 hours", async () => {
  const poor = await setup({ world: { buyerBalance: 9_999n } });
  const got = await poor.call("t");
  assert.deepEqual([got.status, got.paymentState, got.reasonCodes.at(-1), poor.w.seen.authorizations.length], ["refused", "not_paid", "payer_insufficient_balance", 0]);
  const dir = mkdtempSync(join(root, "spend-"));
  const rulesPath = join(dir, "rules.json");
  writeFileSync(rulesPath, '{"version":1,"rules":{"maxPerDayUsd":0.015}}', { mode: 0o600 });
  const second = async (ledger: Any) => {
    const { w, call } = await setup({ options: { spendLedger: sdk.createFileSpendLedger(ledger) } });
    await call("a");
    return [((await call("b")).reasonCodes ?? []).includes("spend_rule_refused"), w.moved()];
  };
  assert.deepEqual(await second({ dir: join(dir, "with"), rulesPath, rulesEnforced: true }), [true, PRICE]);
  assert.deepEqual(await second({ dir: join(dir, "without") }), [false, 2n * PRICE]);
  const note = LANGCHAIN_BEFORE_USE.find((t) => t.startsWith("maxUsd is for one task"))!;
  assert.match(note, /with a rules file.*Without the rules file it sets no limit\. The code is under Options in \/docs\/safe-pay\./);
  assert.match(OPTIONS_NOTES[0]!, /createFileSpendLedger\(\{ dir: .*rulesPath: .*rulesEnforced: true \}\)/);
});

test("a call that throws does not block the next call of the same task", async () => {
  const { w, dir, call } = await setup();
  rmSync(dir, { recursive: true, force: true });
  writeFileSync(dir, "not a folder");
  await assert.rejects(call("t"), /EEXIST|ENOTDIR/);
  rmSync(dir);
  assert.equal((await call("t")).status, "answered");
  assert.equal(w.moved(), PRICE);
});

test("an answer is still returned when it cannot be saved, and long text is marked", async () => {
  const errors: unknown[][] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    const { w, dir, call } = await setup({ path: "/big?n=30000", options: { paymentJournal: sdk.createMemoryPaymentJournal() } });
    const name = createHash("sha256").update(JSON.stringify(["t", `${SELLER}/big?n=30000`, undefined])).digest("hex");
    mkdirSync(join(dir, `${name}.answer.part`));
    const got = await call("t");
    assert.deepEqual([got.status, got.data.length, got.cutHere, w.moved()], ["answered", 20_000, true, PRICE]);
    assert.equal(errors.length, 1);
  } finally {
    console.error = real;
  }
});

test("each row of the reason code table holds in the published package", async () => {
  const row = (start: string) => {
    const found = REASON_CODES.rows.filter((r) => r[0]!.startsWith(start));
    assert.equal(found.length, 1, start);
    return found[0]!.join(" ");
  };
  const run = async (o: { world?: Any; api?: () => Response; seller?: (nth: number, next: () => Promise<Response>) => Promise<Response>; maxUsd?: number; path?: string } = {}) => {
    const w: Any = createOfficialWorld(o.world ?? {});
    let calls = 0;
    const fetch = (async (i: Any, init: Any) => (o.api && String(i?.url ?? i).startsWith("https://vet402.com/") ? o.api() : o.seller && String(i?.url ?? i).startsWith(SELLER) ? o.seller(++calls, () => w.fetch(i, init)) : w.fetch(i, init))) as typeof globalThis.fetch;
    const r = await sdk.safePay(`${SELLER}${o.path ?? "/v2/quote"}`, undefined, { account: w.buyer, maxUsd: o.maxUsd ?? 0.05, fallback: "off", fetch, chainCheckMs: 100, paymentJournal: sdk.createMemoryPaymentJournal() });
    return { status: r.status, money: r.paymentState, codes: r.reasonCodes, verdict: r.attempts[0]!.recommendation, asked: w.seen.api.length, signed: w.seen.authorizations.length };
  };
  let step = 0;
  const none = await run({ api: () => (step++ === 0 ? Response.json({ resource: null }) : Response.json({ error: "not_found", host_known: false }, { status: 404 })) });
  assert.deepEqual([none.status, none.codes, none.verdict], ["refused", ["resource_uncatalogued", "evidence_unavailable"], null]);
  assert.match(row("evidence_unavailable, refused, recommendation null"), /NO RECORD/);
  // 2 回目の 402 が読めない: 売り手が落ちる、番号が変わる、402 の中身が壊れている。
  for (const second of [async () => { throw new TypeError("reset"); }, async () => new Response("no", { status: 500 }), async () => new Response(null, { status: 402, headers: { "payment-required": "%%%" } })]) {
    const r = await run({ seller: (nth, next) => (nth === 1 ? next() : second()) });
    assert.deepEqual([r.status, r.money, r.verdict, r.codes.at(-1), r.signed], ["refused", "not_paid", "ALLOW", "evidence_unavailable", 0]);
  }
  assert.match(row("evidence_unavailable, refused, recommendation ALLOW"), /second 402, or a part of vet402's evidence, could not be read/);
  const down = await run({ api: () => new Response("{}", { status: 500 }) });
  assert.deepEqual([down.status, down.codes], ["degraded", ["evidence_unavailable"]]);
  assert.match(row("evidence_unavailable, degraded"), /NOT CHECKED/);
  for (const [verdict, code] of [["WARN", "payee_recommendation_not_allow"], ["BLOCK", "payee_recommendation_block"]] as const) {
    const r = await run({ world: { verdict } });
    assert.deepEqual([r.verdict, r.codes.includes(code)], [verdict, true]);
    assert.ok(row("payee_recommendation").includes(code) && row("payee_recommendation").includes(verdict));
  }
  const high = await run({ maxUsd: 0.005 });
  assert.deepEqual([high.verdict, high.codes, high.asked], [null, ["price_above_ceiling"], 0]);
  assert.match(row("price_above_ceiling"), /When the first 402 is above it, the verdict is not read and recommendation is null/);
  // 1 回目は上限の中、2 回目が上限の上: 判定は読んだ後。
  const later = await run({
    seller: async (nth, next) => {
      const res = await next();
      if (nth === 1) return res;
      const terms = JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString());
      terms.accepts[0].amount = "60000";
      return new Response(null, { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(terms)).toString("base64") } });
    },
  });
  assert.deepEqual([later.status, later.verdict, later.codes.includes("price_above_ceiling"), later.signed], ["refused", "ALLOW", true, 0]);
  assert.ok((await run({ path: "/v2/late" })).codes.includes("settle_failed"));
  assert.match(row("settle_failed"), /may have moved/);
  assert.match(MEMORY_JOURNAL_NOTE, /createMemoryPaymentJournal\(\)/);
  const md = await renderDocsMarkdown("safe-pay");
  for (const t of [MEMORY_JOURNAL_NOTE, ...REASON_CODES.rows.flat()]) assert.ok(md.includes(t), t);
});

test("the pages are short, pin no version, and are linked from /docs, /docs/sdk.md and llms.txt", async () => {
  const [page, testPage] = [await renderDocsMarkdown("langchain"), await renderDocsMarkdown("langchain-test")];
  for (const md of [page, testPage]) {
    assert.ok(md.length / 3.3 <= 2_150, `${md.length / 3.3}`);
    assert.doesNotMatch(md, /\d+\.\d+\.\d+/);
    assert.doesNotMatch(md.replace(/```[\s\S]*?```/g, ""), /—|;|, not |\b(?:we|our|us|guarantee\w*|insur\w*|audited)\b/i);
  }
  // 払う前に読む判定の 5 つの答えが、どれも頁に在る。
  for (const word of ["ALLOW", "WARN", "BLOCK", "NO RECORD", "NOT CHECKED"]) assert.ok((LANGCHAIN_RESULTS.rows.flat().join(" ") + LANGCHAIN_BEFORE_USE.join(" ")).includes(word), word);
  assert.ok((await renderDocsMarkdown("index")).includes("https://vet402.com/docs/langchain"));
  assert.ok((await renderDocsMarkdown("sdk")).includes("/docs/langchain.md"));
  const llms = readFileSync("public/llms.txt", "utf8");
  for (const p of ["langchain.md", "langchain-test.md"]) assert.ok(llms.includes(`https://vet402.com/docs/${p}`), p);
});
