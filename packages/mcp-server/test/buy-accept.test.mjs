// Acceptance tests of `buy` (S8). What counts is the number of lines in signatures.log: the fake wallet and the fake
// Protect write one line for every signature. Each call runs in a process of its own, on one shared spend ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

const HOST = fileURLToPath(new URL("./helpers/buy-host.mjs", import.meta.url));
const LATE_ANSWER = new URL("./helpers/buy-late-answer.mjs", import.meta.url).href;
const URL_A = "https://seller.test/api/data";
const URL_B = "https://seller.test/api/other";
const buy = (more = {}) => ["buy", { url: URL_A, max_usd: 0.05, ...more }];
const NOT_OFFERED = { quote: { available: false, reason: "not_offered", amount_usd: null, network: null, refund: "none", refund_decided_within_sec: null, required_keys: null } };
const o = { timeout: 90_000 };

function world(t, fake = {}, { config = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "buy-accept-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "spend"), { mode: 0o700 });
  mkdirSync(join(dir, ".vet402/protect"), { recursive: true });
  writeFileSync(join(dir, "wallet.key"), "SECRET KEY TEXT", { mode: 0o600 });
  const configFile = join(dir, ".vet402/protect/config.json");
  if (config) writeFileSync(configFile, JSON.stringify({ payerKeyFile: join(dir, "wallet.key"), orderLedgerDir: dir }), { mode: 0o600 });
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
  const lines = (f) => read(f).split("\n").filter(Boolean);
  const set = (f) => writeFileSync(join(dir, "fake.json"), JSON.stringify(f));
  set(fake);
  const running = new Set();
  t.after(() => { for (const c of running) c.kill("SIGKILL"); });
  /** Starts a server process that runs `steps`. `done` is its results, or null when it was killed. */
  const start = (steps, more = {}) => {
    const child = spawn(process.execPath, ["--import", LATE_ANSWER, HOST, JSON.stringify({ dir, steps, ...more })], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env["PATH"], HOME: dir, LATE_ANSWER_FILE: join(dir, "late-answer") } });
    running.add(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    const done = new Promise((resolve, reject) => child.on("close", (code, signal) => {
      running.delete(child);
      if (signal === "SIGKILL") resolve(null);
      else if (code !== 0) reject(new Error(err || `exit ${code}`));
      else resolve(JSON.parse(out));
    }));
    return { child, done };
  };
  return {
    dir, set, read, configFile, start,
    run: (steps, more) => start(steps, more).done,
    signs: () => lines("signatures.log").length,
    calls: (name) => lines("calls.jsonl").map((l) => JSON.parse(l)).filter((c) => (name === undefined ? true : c.name === name && c.event === "call")),
    events: (event) => lines("calls.jsonl").map((l) => JSON.parse(l)).filter((c) => c.event === event),
    until: async (seen) => { for (const end = Date.now() + 15_000; !seen() && Date.now() < end;) await wait(3); assert.ok(seen(), "the awaited moment came"); },
  };
}
const outOf = (r) => { assert.equal(r.error, undefined); return r.out; };
/** Every answer has the agreed fields, and nothing private or from the seller is in the sentences. */
function wellFormed(a) {
  assert.deepEqual(Object.keys(a).sort(), ["next_action", "payment_info_hash", "payment_state", "reason_codes", "refund_state", "response", "route", "spent_usd", "summary"]);
  assert.ok(["paid", "may_have_paid", "not_paid"].includes(a.payment_state));
  if (a.payment_state === "may_have_paid") assert.equal(a.next_action, "call_buy_again_same_input");
  if (a.next_action === "use_response") assert.ok(a.payment_state === "paid" && a.response !== null);
  assert.doesNotMatch(JSON.stringify({ ...a, response: null }), /CONTENT OF|REQUIRED_KEY_TEXT|SECRET KEY TEXT|proxy-password/);
  return a;
}
const one = async (w, step, more) => wellFormed(outOf((await w.run([step], more))[0]));

// ---- The stand itself ----

test("P01 the fake Protect signs one time for two processes", o, async (t) => {
  const w = world(t, { barrier: 2 });
  await Promise.all([w.run([buy()]), w.run([buy()])]);
  assert.equal(w.signs(), 1);
});

test("P02 the wallet of the host counts every signature: two purchases in a row are two lines", o, async (t) => {
  const w = world(t);
  const pay = ["safe_pay", { url: URL_A, maxUsd: 0.05 }];
  const [a, b] = await w.run([pay, pay]);
  assert.deepEqual([a.out.payment_state, b.out.payment_state], ["paid", "paid"]);
  assert.equal(w.signs(), 2);
});

test("P03 safe_pay in two processes at the same time signs one time", o, async (t) => {
  const w = world(t, { barrier: 2 });
  const pay = ["safe_pay", { url: URL_A, maxUsd: 0.05 }];
  await Promise.all([w.run([pay]), w.run([pay])]);
  assert.equal(w.signs(), 1);
});

test("P04 the fake Protect and safe_pay see each other on the ledger", o, async (t) => {
  const w = world(t, { crash: "after_sign" });
  await w.run([buy()]);
  assert.equal(w.signs(), 1);
  const [r] = await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
  assert.notEqual(r.out.payment_state, "not_paid");
  assert.equal(w.signs(), 1);
});

// ---- One request, one signature ----

test("A00 a plain purchase through Protect", o, async (t) => {
  const w = world(t);
  const a = await one(w, buy());
  assert.deepEqual([a.payment_state, a.route, a.refund_state, a.spent_usd, a.next_action], ["paid", "protect", "possible", 0.01, "use_response"]);
  assert.match(a.response.body_preview, /CONTENT OF/);
  assert.match(a.payment_info_hash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(w.events("wrong_input"), []);
  const b = await one(w, buy());
  assert.deepEqual([b.payment_state, b.spent_usd, b.payment_info_hash], ["paid", 0, a.payment_info_hash]);
  assert.match(b.response.body_preview, /CONTENT OF/);
  assert.equal(w.signs(), 1);
});

test("A01 the same buy two times at once in one process", o, async (t) => {
  const w = world(t);
  const [r] = await w.run([[buy(), buy()]]);
  assert.deepEqual(r.all[0], r.all[1]);
  wellFormed(outOf(r.all[0]));
  assert.equal(w.signs(), 1);
  assert.equal(w.calls("protect_pay").length, 1);
});

test("A01b at once in one process, but one asks for a refund and one has another limit", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const [r] = await w.run([[buy(), buy({ refund: "required" }), buy({ max_usd: 0.001 })]]);
  const [plain, required, small] = r.all.map(outOf);
  assert.equal(plain.payment_state, "paid");
  for (const a of [required, small]) assert.notEqual(a.route === "direct" && a.payment_state === "paid" && a.spent_usd > 0, true);
  assert.equal(w.signs(), 1);
  // Through Protect one of them waits, and then receives what the other one bought.
  const p = world(t);
  const [both] = await p.run([[buy(), buy({ max_usd: 0.04 })]]);
  // Either of the two calls may be the one that pays. Exactly one does.
  assert.deepEqual(both.all.map((x) => [x.out.payment_state, x.out.spent_usd]).sort((a, b) => b[1] - a[1]), [["paid", 0.01], ["paid", 0]]);
  assert.deepEqual(p.calls("protect_pay").map((c) => c.args.resume_only === true), [false, true]);
});

const pairs = [
  ["A02 buy and buy", buy(), buy(), {}],
  ["A02b buy and buy on the direct way", buy(), buy(), NOT_OFFERED],
  ["A03 buy through Protect and safe_pay", buy(), ["safe_pay", { url: URL_A, maxUsd: 0.05 }], {}],
  ["A03b buy on the direct way and safe_pay", buy(), ["safe_pay", { url: URL_A, maxUsd: 0.05 }], NOT_OFFERED],
  ["A04 buy through Protect and find_and_pay", buy(), ["find_and_pay", { url: URL_A, mode: "buy", maxUsd: 0.05 }], {}],
  ["A04b buy on the direct way and find_and_pay", buy(), ["find_and_pay", { url: URL_A, mode: "buy", maxUsd: 0.05 }], NOT_OFFERED],
];
for (const [name, a, b, fake] of pairs) {
  test(`${name}, in two processes at once, 25 times`, { timeout: 240_000 }, async (t) => {
    for (let i = 0; i < 25; i += 1) {
      const w = world(t, { barrier: 2, ...fake });
      const [[x], [y]] = await Promise.all([w.run([a]), w.run([b])]);
      assert.equal(w.signs(), 1, `round ${i}`);
      for (const r of [x, y]) if (r.out?.payment_state === "not_paid") assert.fail(`round ${i}: a payment for the same request was made and one call said not_paid`);
    }
  });
}

for (const [name, crash, total] of [["A05", "before_row", 1], ["A06", "after_row", 0], ["A07", "after_sign", 1], ["A08", "before_answer", 1]]) {
  test(`${name} the child ends ${crash}`, o, async (t) => {
    const w = world(t, { crash });
    const first = await one(w, buy());
    assert.equal(first.payment_state, "may_have_paid");
    const second = await one(w, buy());
    assert.equal(w.signs(), total);
    assert.equal(second.payment_state, total === 1 ? "paid" : "may_have_paid");
  });
}

test("A09 the server is killed while Protect signs", o, async (t) => {
  const w = world(t, { payDelayMs: 1500 });
  const { child, done } = w.start([buy()]);
  await w.until(() => w.signs() === 1);
  child.kill("SIGKILL");
  assert.equal(await done, null);
  const a = await one(w, buy());
  assert.equal(a.payment_state, "paid");
  assert.equal(w.signs(), 1);
  assert.deepEqual(w.events("signal"), []);
});

test("A10 the server is killed after a signature on the direct way", o, async (t) => {
  const w = world(t, { ...NOT_OFFERED, killAfterDirectSign: true });
  assert.equal(await w.run([buy()]), null);
  assert.equal(w.signs(), 1);
  w.set(NOT_OFFERED);
  const a = await one(w, buy());
  assert.notEqual(a.payment_state, "not_paid");
  assert.equal(w.signs(), 1);
});

test("A11 safe_pay buys the same thing while buy waits for the quote", o, async (t) => {
  for (const fake of [{}, NOT_OFFERED]) {
    const w = world(t, { ...fake, quoteDelayMs: 2500 });
    const waiting = w.start([buy()]);
    await w.until(() => existsSync(join(w.dir, "quoting")));
    const [other] = await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
    assert.equal(other.out.payment_state, "paid");
    const [mine] = await waiting.done;
    assert.equal(w.signs(), 1);
    assert.notEqual(wellFormed(outOf(mine)).payment_state, "not_paid");
  }
});

// ---- Late answers ----

/** Until here `protect_pay` is held, so its time limit always comes first. */
const untilLate = ["late"];

test("A12 a late answer goes to the next buy one time, and the child gets no signal", o, async (t) => {
  const w = world(t, { holdPay: "after_sign" });
  const steps = [buy(), untilLate, buy(), ["undelivered", { url: URL_A }]];
  const [first, , second, after] = await w.run(steps, { protectCallTimeoutMs: 300 });
  assert.equal(wellFormed(outOf(first)).payment_state, "may_have_paid");
  const late = wellFormed(outOf(second));
  assert.deepEqual([late.payment_state, late.route, late.spent_usd, late.next_action], ["paid", "protect", 0.01, "use_response"]);
  assert.match(late.response.body_preview, /CONTENT OF/);
  assert.equal(after.out, null);
  assert.equal(w.signs(), 1);
  assert.equal(w.calls("protect_pay").length, 1);
  assert.deepEqual(w.events("signal"), []);
});

test("A12b the next buy comes before the late answer: Protect is not asked to pay again", o, async (t) => {
  const w = world(t, { holdPay: "after_sign" });
  const [first, second] = await w.run([buy(), buy(), untilLate], { protectCallTimeoutMs: 400 });
  assert.equal(outOf(first).payment_state, "may_have_paid");
  assert.notEqual(wellFormed(outOf(second)).payment_state, "not_paid");
  assert.equal(w.calls("protect_pay").filter((c) => c.args.resume_only !== true).length, 1);
  assert.equal(w.signs(), 1);
});

test("A12c the time runs out before Protect signs: the next buy does not ask it to pay again", o, async (t) => {
  const w = world(t, { holdPay: "before_sign" });
  const [first, second, , third] = await w.run([buy(), buy(), untilLate, buy()], { protectCallTimeoutMs: 300 });
  for (const r of [first, second]) assert.deepEqual([wellFormed(outOf(r)).payment_state, outOf(r).response], ["may_have_paid", null]);
  assert.equal(w.calls("protect_pay").length, 1);
  assert.deepEqual([outOf(third).payment_state, outOf(third).spent_usd, w.signs()], ["paid", 0.01, 1]);
});

test("A13 another tool sees the late answer of the same request only, one time", o, async (t) => {
  const w = world(t, { holdPay: "after_sign" });
  const ask = (more = {}) => ["undelivered", { url: URL_A, ...more }];
  const r = await w.run([buy(), ask(), untilLate, ask({ method: "POST" }), ask({ method: "POST", body: "{}" }), ask({ off: true }), ask({ method: "GET" }), ask()], { protectCallTimeoutMs: 200 });
  // Still running: nobody may pay, and there is nothing to use yet.
  assert.deepEqual([r[1].out.payment_state, r[1].out.response], ["may_have_paid", null]);
  for (const i of [3, 4, 5]) assert.equal(r[i].out, null);
  assert.equal(r[6].out.payment_state, "paid");
  assert.match(r[6].out.response.body_preview, /CONTENT OF/);
  assert.equal(r[7].out, null);
});

test("A13b the three tools that pay look for a late answer before they pay", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/index.ts", import.meta.url)), "utf8");
  const back = "if (bought !== null) return { content: [{ type: \"text\" as const, text: JSON.stringify(bought, null, 2) }] };";
  for (const asked of ["takeUndeliveredBuyAnswer({ url, method, body, headers }", "takeUndeliveredBuyAnswer({ url }", "takeUndeliveredBuyAnswer({ url: resource, method, body, headers }"]) {
    const at = src.indexOf(asked);
    assert.ok(at > 0, asked);
    assert.equal(src.slice(src.indexOf("\n", at)).trimStart().startsWith(back), true, asked);
  }
});

test("A14 the session budget comes back only when Protect says that it signed nothing", o, async (t) => {
  const no = { paid: false, signedNow: false };
  const cases = [
    ["not signed", { payRaw: no }, 0], ["no signedNow", { payRaw: { paid: false } }, 0.05], ["a crash", { crash: "after_sign" }, 0.05],
    ["an error", { payRaw: { error: "x" } }, 0.05], ["signed, not paid", { payRaw: { paid: false, signedNow: true } }, 0.05],
  ];
  for (const [name, fake, held] of cases) {
    const [r] = await world(t, fake).run([buy()]);
    assert.equal(Math.round(r.session * 1e6) / 1e6, held, name);
  }
  // Late: held while it is open, given back one time.
  const late = await world(t, { payRaw: no, holdPay: "after_sign" }).run([buy(), untilLate, buy({ url: URL_A })], { protectCallTimeoutMs: 200 });
  assert.equal(late[0].session, 0.05);
  assert.equal(late[1].session, 0);
  assert.ok(late[2].session >= 0);
  const paid = await world(t).run([buy()]);
  assert.ok(paid[0].session >= 0.01);
});

test("A14b over the session budget nothing is signed, and an earlier purchase is still told", o, async (t) => {
  const w = world(t);
  const a = await one(w, buy(), { env: { VOUCH_SESSION_MAX_USD: "0.01" } });
  assert.deepEqual([a.payment_state, w.signs()], ["not_paid", 0]);
  const bought = await one(w, buy());
  const again = await one(w, buy({ buy_again: bought.payment_info_hash }), { env: { VOUCH_SESSION_MAX_USD: "0.01" } });
  assert.deepEqual([again.payment_state, again.spent_usd, w.signs()], ["paid", 0, 1]);
  assert.match(again.summary, /^This call bought nothing\./);
});

// ---- When it must not pay ----

test("A14c over the session budget, or without the mark, while another program pays", o, async (t) => {
  const over = { VOUCH_SESSION_MAX_USD: "0.01" };
  // Delivered, delivered, and signed by a program that ended before it had an answer.
  for (const [name, env, more] of [["session", over, {}], ["mark", {}, {}], ["killed", over, { killAfterDirectSign: true }]]) {
    const w = world(t, { secondOrderDelayMs: 15_000, ...more });
    if (name === "mark") writeFileSync(join(w.dir, ".vet402/buy"), "");
    const waiting = w.start([buy()], { env });
    await w.until(() => existsSync(join(w.dir, "ordering")));
    await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
    writeFileSync(join(w.dir, "go-on"), "");
    const [r] = await waiting.done;
    assert.deepEqual([outOf(r).payment_state, w.signs(), w.calls("protect_pay").length], ["may_have_paid", 1, 0], name);
  }
});

test("A15 an order opens between the decision and the direct payment", o, async (t) => {
  const w = world(t, { ...NOT_OFFERED, openAfterOrders: 1 });
  const a = await one(w, buy());
  assert.equal(w.signs(), 0);
  assert.equal(a.payment_state, "may_have_paid");
});

test("A15b an order opens between the decision and the payment through Protect", o, async (t) => {
  const w = world(t, { openAfterOrders: 1 });
  assert.equal((await one(w, buy())).payment_state, "may_have_paid");
  assert.ok(w.calls("protect_pay").every((c) => c.args.resume_only === true));
  assert.equal(w.signs(), 0);
});

test("A16 without Protect: direct only when all four signs say it was never used", o, async (t) => {
  const never = world(t, {}, { config: false });
  const a = await one(never, buy(), { protect: false });
  assert.deepEqual([a.route, a.payment_state, never.signs()], ["direct", "paid", 1]);
  const missing = [
    ["a config", (w) => writeFileSync(w.configFile, "{")],
    ["a config that cannot be read", (w) => { writeFileSync(w.configFile, "{}"); chmodSync(join(w.dir, ".vet402/protect"), 0o000); }],
    ["a config behind a broken link", (w) => symlinkSync(join(w.dir, "gone"), w.configFile)],
    ["the mark", (w) => { mkdirSync(join(w.dir, ".vet402/buy"), { recursive: true }); writeFileSync(join(w.dir, ".vet402/buy/protect-used"), ""); }],
    ["a ledger that cannot be read", (w) => writeFileSync(join(w.dir, "spend/ledger-v1.json"), "{")],
  ];
  for (const [name, change] of missing) {
    const w = world(t, {}, { config: false });
    change(w);
    const r = await one(w, buy(), { protect: false });
    chmodSync(join(w.dir, ".vet402/protect"), 0o700);
    assert.deepEqual([r.route, r.payment_state, w.signs()], ["none", "may_have_paid", 0], name);
  }
  const row = world(t);
  await one(row, buy());
  rmSync(row.configFile);
  rmSync(join(row.dir, ".vet402/buy"), { recursive: true });
  const r = await one(row, buy(), { protect: false });
  assert.deepEqual([r.route, row.signs()], ["none", 1], "a row of Protect on the ledger");
  const off = world(t, {}, { config: false });
  const s = await one(off, buy(), { protect: false, env: { VET402_SPEND_DIR: "off" } });
  assert.deepEqual([s.route, off.signs()], ["none", 0], "the ledger is off");
});

test("A17 another wallet, a copy of the wallet file, no wallet file, or only a key in the environment", o, async (t) => {
  for (const name of ["other", "copy", "env", "gone"]) {
    const w = world(t);
    if (name === "other") writeFileSync(join(w.dir, "second.key"), "ANOTHER", { mode: 0o600 });
    if (name === "copy") copyFileSync(join(w.dir, "wallet.key"), join(w.dir, "second.key"));
    const env = name === "env" ? { VET402_WALLET_FILE: "", VOUCH_PAYER_PRIVATE_KEY: `0x${"11".repeat(32)}` } : { VET402_WALLET_FILE: join(w.dir, "second.key") };
    const a = await one(w, buy(), { env });
    assert.deepEqual([a.route, a.payment_state, w.signs()], ["none", "may_have_paid", 0], name);
  }
});

test("A18 an order for something else at the shop is finished first, and stays out of the answer", o, async (t) => {
  const w = world(t, { crash: "after_sign" });
  await one(w, buy({ url: URL_B }));
  assert.equal(w.signs(), 1);
  const a = await one(w, buy());
  const resumes = w.calls("protect_pay").filter((c) => c.args.resume_only === true);
  assert.deepEqual(resumes.map((c) => c.args.url), [URL_B]);
  assert.ok(resumes.every((c) => c.args.buy_again === undefined));
  assert.deepEqual(w.events("wrong_input"), []);
  assert.deepEqual([a.payment_state, w.signs()], ["paid", 2]);
  assert.match(a.response.body_preview, /CONTENT OF https:\/\/seller\.test\/api\/data/);
  assert.notEqual(a.payment_info_hash, resumes[0].args.paymentInfoHash);
});

test("A18b a late answer about the other order is not given as this purchase", o, async (t) => {
  const w = world(t, { crash: "after_sign" });
  await one(w, buy({ url: URL_B }));
  w.set({ holdPay: "after_sign" });
  const [first, , second] = await w.run([buy(), untilLate, buy()], { protectCallTimeoutMs: 200 });
  for (const r of [first, second]) assert.doesNotMatch(JSON.stringify(outOf(r)), /CONTENT OF https:\/\/seller\.test\/api\/other/);
  assert.doesNotMatch(JSON.stringify(outOf(first)), /"payment_state":"paid"/);
});

test("A19 buy again, when the row of the earlier purchase is still open", o, async (t) => {
  const w = world(t, { rowStays: false });
  const a = await one(w, buy());
  const again = buy({ buy_again: a.payment_info_hash });
  const b = await one(w, again);
  assert.deepEqual([b.payment_state, b.route, w.signs()], ["paid", "protect", 2]);
  assert.notEqual(b.payment_info_hash, a.payment_info_hash);
  assert.deepEqual(w.events("wrong_input"), []);
  const stuck = world(t, { rowStays: true });
  const c = await one(stuck, buy());
  const before = stuck.calls("protect_pay").length;
  const d = await one(stuck, buy({ buy_again: c.payment_info_hash }));
  assert.equal(stuck.signs(), 1);
  assert.match(d.summary, /^This call bought nothing\./);
  assert.equal(d.spent_usd, 0);
  assert.equal(stuck.calls("protect_pay").length, before + 1, "read again one time");
});

test("A19b buy again, and another program pays for the same thing before Protect signs", o, async (t) => {
  const w = world(t);
  const a = await one(w, buy());
  w.set({ waitBeforePayMs: 2500 });
  const before = w.calls("protect_pay").length;
  const waiting = w.start([buy({ buy_again: a.payment_info_hash })]);
  await w.until(() => w.calls("protect_pay").length > before);
  await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05, allowRepeatPayment: true }]]);
  assert.equal(w.signs(), 2, "the other program paid while Protect waited");
  const [r] = await waiting.done;
  assert.equal(w.signs(), 2, "Protect does not sign on top of it");
  assert.equal(outOf(r).spent_usd, 0);
});

test("A32 the direct way: the same call never pays twice, also when its answer was lost, and buy_again pays one time", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const first = await one(w, buy());
  assert.deepEqual([first.route, first.payment_state, w.signs()], ["direct", "paid", 1]);
  assert.match(first.payment_info_hash, /^0x[0-9a-f]{64}$/);
  for (let i = 0; i < 2; i += 1) {
    const same = await one(w, buy());
    assert.deepEqual([same.payment_state, same.spent_usd, same.response, same.payment_info_hash, w.signs()], ["paid", 0, null, first.payment_info_hash, 1]);
    assert.match(same.summary, /already bought/);
  }
  const other = await one(w, buy({ buy_again: `0x${"12".repeat(32)}` }));
  assert.deepEqual([other.payment_state, other.spent_usd, w.signs()], ["paid", 0, 1]);
  const again = buy({ buy_again: first.payment_info_hash });
  const second = await one(w, again);
  assert.deepEqual([second.payment_state, second.spent_usd, w.signs()], ["paid", 0.01, 2]);
  assert.notEqual(second.payment_info_hash, first.payment_info_hash);
  // The answer of the second purchase is lost too: the same buy_again is the same purchase.
  const replay = await one(w, again);
  assert.deepEqual([replay.payment_state, replay.spent_usd, replay.payment_info_hash, w.signs()], ["paid", 0, second.payment_info_hash, 2]);
  assert.match(replay.summary, /^This call bought nothing\./);
});

test("A32b what was bought directly is known when Protect is offered later, and buy_again then pays through Protect", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const first = await one(w, buy());
  w.set({});
  const same = await one(w, buy());
  assert.deepEqual([same.payment_state, same.spent_usd, w.signs()], ["paid", 0, 1]);
  const again = await one(w, buy({ buy_again: first.payment_info_hash }));
  assert.deepEqual([again.route, again.payment_state, w.signs()], ["protect", "paid", 2]);
  assert.deepEqual(w.events("wrong_input"), []);
});

test("A32c buy_again on the direct way that is refused buys nothing and still says the earlier purchase is paid", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const first = await one(w, buy());
  const again = buy({ buy_again: first.payment_info_hash });
  const limited = await one(w, again, { env: { VOUCH_MAX_PER_TX_USD: "0.005" } });
  assert.deepEqual([limited.payment_state, limited.spent_usd, w.signs()], ["paid", 0, 1]);
  assert.match(limited.summary, /^This call bought nothing\./);
  w.set({ ...NOT_OFFERED, verdict: "BLOCK" });
  const blocked = await one(w, again);
  assert.deepEqual([blocked.payment_state, blocked.spent_usd, w.signs()], ["paid", 0, 1]);
});

test("A32d the clock went back between two purchases: the same buy_again is still one purchase", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const first = await one(w, buy());
  // The first purchase now has a time that is later than everything after it.
  const file = join(w.dir, "spend/ledger-v1.json");
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  ledger.rows = ledger.rows.map((row) => ({ ...row, at: row.at + 86_400_000, updatedAt: row.updatedAt + 86_400_000 }));
  writeFileSync(file, JSON.stringify(ledger), { mode: 0o600 });
  const again = buy({ buy_again: first.payment_info_hash });
  const second = await one(w, again);
  assert.deepEqual([second.payment_state, second.spent_usd, w.signs()], ["paid", 0.01, 2]);
  for (let i = 0; i < 2; i += 1) {
    const replay = await one(w, again);
    assert.deepEqual([replay.payment_state, replay.spent_usd, replay.payment_info_hash, w.signs()], ["paid", 0, second.payment_info_hash, 2]);
  }
});

test("A32e bought again through Protect, and Protect lost its orders: the ledger still knows the purchase", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const first = await one(w, buy());
  w.set({});
  const again = buy({ buy_again: first.payment_info_hash });
  const second = await one(w, again);
  assert.deepEqual([second.route, second.payment_state, w.signs()], ["protect", "paid", 2]);
  // With the order still there, the same call receives that purchase.
  await one(w, again);
  assert.equal(w.signs(), 2);
  rmSync(join(w.dir, "orders.json"));
  for (const call of [again, buy()]) {
    const replay = await one(w, call);
    assert.deepEqual([replay.payment_state, replay.spent_usd, w.signs()], ["paid", 0, 2]);
  }
});

test("A32f buy, and another program pays for the same thing after the records were read: one signature", o, async (t) => {
  const w = world(t, { ...NOT_OFFERED, secondOrderDelayMs: 15_000 });
  const waiting = w.start([buy()]);
  await w.until(() => existsSync(join(w.dir, "ordering")));
  await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
  writeFileSync(join(w.dir, "go-on"), "");
  const [r] = await waiting.done;
  assert.equal(w.signs(), 1);
  assert.notEqual(outOf(r).payment_state, "not_paid");
});

test("A32g Protect was chosen, and another program paid in between: Protect is not asked to pay", o, async (t) => {
  const w = world(t, { secondOrderDelayMs: 15_000 });
  const waiting = w.start([buy()]);
  await w.until(() => existsSync(join(w.dir, "ordering")));
  await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
  writeFileSync(join(w.dir, "go-on"), "");
  const [r] = await waiting.done;
  assert.deepEqual([w.signs(), w.calls("protect_pay").length, outOf(r).spent_usd], [1, 0, 0]);
  assert.equal(outOf(r).payment_state, "paid");
});

test("A32h the clock goes back while Protect waits, and another program pays: Protect does not pay on top of it", o, async (t) => {
  const w = world(t);
  w.set({ waitBeforePayMs: 6_000 });
  const waiting = w.start([buy()]);
  await w.until(() => w.calls("protect_pay").length > 0);
  await w.run([["safe_pay", { url: URL_A, maxUsd: 0.05 }]]);
  assert.equal(w.signs(), 1, "the other program paid while Protect waited");
  // The time of that payment is a day before the call, as after a clock that went back.
  const file = join(w.dir, "spend/ledger-v1.json");
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  ledger.rows = ledger.rows.map((row) => ({ ...row, at: row.at - 86_400_000, updatedAt: row.updatedAt - 86_400_000 }));
  writeFileSync(file, JSON.stringify(ledger), { mode: 0o600 });
  const [r] = await waiting.done;
  assert.deepEqual([w.signs(), outOf(r).spent_usd], [1, 0]);
  assert.notEqual(outOf(r).payment_state, "not_paid");
});

test("A20 buy_again that names no purchase", o, async (t) => {
  const w = world(t);
  const other = `0x${"12".repeat(32)}`;
  const none = await one(w, buy({ buy_again: other }));
  assert.deepEqual([none.payment_state, w.signs()], ["not_paid", 0]);
  const [bad] = await w.run([buy({ buy_again: "0x12" })]);
  assert.match(bad.error, /buy_again/);
  const a = await one(w, buy());
  const wrong = await one(w, buy({ buy_again: other }));
  assert.deepEqual([wrong.spent_usd, wrong.payment_info_hash, w.signs()], [0, a.payment_info_hash, 1]);
  assert.match(wrong.summary, /^This call bought nothing\./);
});

test("A20b buy_again that ran out of time is one purchase with the next same call, and another one with another number", o, async (t) => {
  const w = world(t);
  const a = await one(w, buy());
  w.set({ holdPay: "after_sign" });
  const again = buy({ buy_again: a.payment_info_hash });
  const [first, , plain, second] = await w.run([again, untilLate, buy(), again], { protectCallTimeoutMs: 200 });
  assert.equal(outOf(first).payment_state, "may_have_paid");
  assert.equal(outOf(plain).spent_usd, 0);
  assert.deepEqual([outOf(second).payment_state, outOf(second).spent_usd], ["paid", 0.01]);
  assert.equal(w.signs(), 2);
});

test("A21 two things at one shop at once: what was not paid is not called paid", o, async (t) => {
  const w = world(t);
  const [r] = await w.run([[buy(), buy({ url: URL_B })]]);
  const answers = r.all.map((x) => wellFormed(outOf(x)));
  const paidFor = w.read("signatures.log");
  for (const [i, url] of [URL_A, URL_B].entries()) {
    const signed = paidFor.includes(url);
    assert.equal(answers[i].payment_state === "paid", signed, url);
    if (!signed) assert.equal(answers[i].payment_state, "not_paid", url);
  }
});

test("A22 a request with a body or headers does not get the content of the plain purchase", o, async (t) => {
  const post = { method: "POST" };
  for (const [state, more] of ["paid", "returned"].flatMap((x) => [[x, { ...post, body: "{\"q\":1}" }], [x, { ...post, headers: { "x-a": "1" } }]])) {
    const w = world(t);
    await one(w, buy(post));
    if (state === "returned") writeFileSync(join(w.dir, "orders.json"), w.read("orders.json").replace('"state":"paid"', '"state":"returned"'));
    const a = await one(w, buy(more));
    assert.deepEqual([a.response, a.spent_usd, w.signs()], [null, 0, 1]);
    assert.match(a.summary, /^This call bought nothing\./);
  }
});

test("A23 a quote that asks for a deposit is not taken", o, async (t) => {
  for (const deposit_usd of [1, null, "0", -1, true]) {
    const w = world(t, { quote: { deposit_usd } });
    for (const refund of ["required", "preferred", "not_needed"]) {
      const a = await one(w, buy({ refund }));
      assert.deepEqual([a.route, w.signs()], ["none", 0], `${deposit_usd} ${refund}`);
    }
  }
  assert.equal((await one(world(t, { quote: { deposit_usd: 0 } }), buy({ refund: "required" }))).route, "protect");
});

test("A24 the config changes after the start: a new child decides, and without one nothing is paid", o, async (t) => {
  const w = world(t);
  const text = readFileSync(w.configFile, "utf8");
  const [, , r] = await w.run([buy({ url: URL_B }), ["write", { file: ".vet402/protect/config.json", text: `${text} ` }], buy()]);
  assert.equal(outOf(r).payment_state, "paid");
  assert.equal(w.events("start").length, 2);
  const broken = world(t);
  const [, , s] = await broken.run([buy({ url: URL_B }), ["write", { file: ".vet402/protect/config.json", text: "{" }], buy()]);
  assert.deepEqual([outOf(s).route, outOf(s).payment_state, broken.signs()], ["none", "may_have_paid", 1]);
});

test("A25 a child that did not start does not stop later purchases", o, async (t) => {
  const w = world(t);
  const good = readFileSync(w.configFile, "utf8");
  writeFileSync(w.configFile, "{");
  const [a, , , b] = await w.run([buy(), ["write", { file: ".vet402/protect/config.json", text: good }], ["wait", { ms: 6000 }], buy()]);
  assert.deepEqual([outOf(a).payment_state, outOf(b).payment_state, w.signs()], ["may_have_paid", "paid", 1]);
});

// ---- What the answer says ----

test("A26 the amount is what was paid, and content is never made up", o, async (t) => {
  const a = await one(world(t, { price: 0.02 }), buy());
  assert.equal(a.spent_usd, 0.02);
  const empty = await one(world(t, { payExtra: { body: null } }), buy());
  assert.deepEqual([empty.payment_state, empty.response], ["paid", null]);
  assert.notEqual(empty.next_action, "use_response");
  const direct = await one(world(t, NOT_OFFERED), buy());
  assert.deepEqual([direct.route, direct.payment_state, direct.spent_usd, direct.refund_state], ["direct", "paid", 0.01, "none"]);
  const long = await one(world(t, { payExtra: { body: "x".repeat(300_000) } }), buy());
  assert.equal(long.response.truncated, true);
  assert.ok(long.response.body_preview.length < 300_000);
});

test("A26b a paid answer that has an odd shape is still told as paid, and it is not an error", o, async (t) => {
  for (const body of [5, {}, [], true]) {
    const w = world(t, { payExtra: { body } });
    const a = await one(w, buy());
    assert.deepEqual([a.payment_state, w.signs()], ["paid", 1], JSON.stringify(body));
  }
});

test("A27 nothing private in the answers, and the child sees only what is allowed", o, async (t) => {
  const w = world(t);
  const env = { HTTPS_PROXY: "http://u:proxy-password@127.0.0.1:1", VOUCH_API_KEY: "SECRET API KEY" };
  await one(w, buy(), { env });
  const child = w.events("start")[0].env;
  assert.doesNotMatch(JSON.stringify(child), /proxy-password|SECRET API KEY/);
});

test("A29 the owner's limit holds for both ways", o, async (t) => {
  for (const fake of [{}, NOT_OFFERED]) {
    const w = world(t, fake);
    const a = await one(w, buy({ max_usd: 5 }), { env: { VOUCH_MAX_PER_TX_USD: "0.005" } });
    assert.deepEqual([a.payment_state, w.signs()], ["not_paid", 0]);
    assert.ok(w.calls().filter((c) => c.args?.max_usd !== undefined).every((c) => c.args.max_usd <= 0.005));
  }
});

test("A30 input that is not valid pays nothing", o, async (t) => {
  const w = world(t, NOT_OFFERED);
  const post = (body) => buy({ method: "POST", body });
  const bad = [buy({ body: "{}" }), post(""), post("{"), post("\"\ud800\""), post(JSON.stringify("y".repeat(65_535)))];
  for (const r of await w.run(bad)) assert.match(r.error, /body/);
  assert.equal(w.signs(), 0);
  const big = JSON.stringify("y".repeat(65_534));
  assert.equal(Buffer.byteLength(big), 65_536);
  for (const body of ["{\"m\":\"😀\"}", big]) {
    const [r] = await w.run([post(body)]);
    assert.equal(r.error, undefined);
  }
});

test("A31 BLOCK and an unread verdict pay nothing, and the shop is not asked for a quote", o, async (t) => {
  for (const verdict of ["BLOCK", "SOMETHING_NEW"]) {
    const w = world(t, { verdict });
    const a = await one(w, buy());
    assert.deepEqual([a.route, a.payment_state, w.signs(), w.calls("protect_quote").length], ["none", "not_paid", 0, 0], verdict);
  }
});
