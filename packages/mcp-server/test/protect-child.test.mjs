// The child process for Protect (S8 PR 2, 2026-12-30), against a fake one. The real package is not started here.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NO_ANSWER, PROTECT_CALL_TIMEOUT_MS, buyEntryOn, protectChildEnv, startProtectChild } from "../dist/protect-child.js";
import { readProtectOrder, readProtectPay, readProtectQuote, stateAfterProtectPay } from "../dist/buy-route.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const root = mkdtempSync(join(tmpdir(), "protect-child-"));
const logs = [];
const { PATH } = process.env;
const SECRET = `0x${"5e".repeat(32)}`;
let n = 0;

/** One installed package, wallet and config of its own. */
function world(fake = {}, { pkg = {}, config = {}, env = {} } = {}) {
  const dir = join(root, String(++n));
  mkdirSync(dir);
  const at = (f) => join(dir, f);
  copyFileSync(here("./helpers/fake-protect.mjs"), at("vet402-protect.mjs"));
  writeFileSync(at("package.json"), JSON.stringify({ name: "@vet402/protect", version: "9.9.9", type: "module", bin: { "vet402-protect": "vet402-protect.mjs", "vet402-protect-reclaim": "vet402-protect-reclaim.mjs" }, ...pkg }));
  writeFileSync(at("wallet.key"), SECRET, { mode: 0o600 });
  writeFileSync(at("config.json"), JSON.stringify({ payerKeyFile: at("wallet.key"), orderLedgerDir: at("orders"), fake: { log: at("log"), ...fake }, ...config }), { mode: 0o600 });
  logs.push(at("log"));
  return {
    at,
    options: {
      entry: at("vet402-protect.mjs"), version: "9.9.9", configFile: at("config.json"),
      env: { VET402_BUY_ENTRY: "on", VET402_WALLET_FILE: at("wallet.key"), HOME: dir, PATH, ...env },
    },
    events: (name) => eventsOf(at("log")).filter((e) => name === undefined || e.event === name),
  };
}
const eventsOf = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 5_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (check()) return;
  assert.fail(`not within ${ms} ms: ${what}`);
}
const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function started(w) {
  const s = await startProtectChild(w.options);
  assert.equal(s.ok, true, JSON.stringify(s));
  return s.child;
}
async function leaves(w, child) {
  child.close();
  await until("the child leaves", () => !running(child.pid));
  assert.deepEqual(w.events("signal"), []);
}
const readAs = (answer) => [readProtectPay(answer).state, readProtectOrder(answer).state, readProtectQuote(answer, 1).kind];

after(async () => {
  const pids = logs.flatMap((f) => eventsOf(f).filter((e) => e.event === "start").map((e) => e.pid));
  assert.ok(pids.length > 0);
  await until("every fake child is gone", () => pids.every((pid) => !running(pid)));
  rmSync(root, { recursive: true, force: true });
});

test("the entry is off unless the variable says on", () => {
  for (const v of ["on", " ON "]) assert.equal(buyEntryOn({ VET402_BUY_ENTRY: v }), true);
  for (const v of [undefined, "", "off", "1", "true", "yes"]) assert.equal(buyEntryOn({ VET402_BUY_ENTRY: v }), false);
});

test("nothing starts when it is off, or when the package, the config or the wallet is not the expected one", async () => {
  const cases = [
    ["off", world({}, { env: { VET402_BUY_ENTRY: undefined } })],
    ["wrong_version", world({}, { pkg: { version: "0.1.2" } })],
    ["wrong_version", world({}, { pkg: { name: "vet402-protect" } })],
    ["wrong_version", world({}, { pkg: { bin: undefined } })],
    ["test_ledger", world({}, { env: { VET402_TEST_SPEND_RULES_HOME: "/t" } })],
    ["config_unusable", world({}, { config: { payerKeyFile: undefined } })],
    ["config_unusable", world({}, { config: { payerKeyFile: "wallet.key" } })],
    ["config_unusable", world({}, { config: { orderLedgerDir: "orders" } })],
    ["other_wallet", world({}, { env: { VET402_WALLET_FILE: undefined } })],
  ];
  const copy = world();
  writeFileSync(copy.at("other.key"), SECRET, { mode: 0o600 });
  copy.options.env.VET402_WALLET_FILE = copy.at("other.key");
  const broken = world();
  writeFileSync(broken.at("config.json"), "{");
  const noPackage = world();
  rmSync(noPackage.at("package.json"));
  const relative = world();
  relative.options.entry = "vet402-protect.mjs";
  // The other program of the package, and paths that the child would read as other files.
  const reclaim = world();
  reclaim.options.entry = reclaim.at("vet402-protect-reclaim.mjs");
  copyFileSync(here("./helpers/fake-protect.mjs"), reclaim.options.entry);
  for (const key of ["payerKeyFile", "orderLedgerDir"]) {
    const spaced = world();
    const config = JSON.parse(readFileSync(spaced.at("config.json"), "utf8"));
    writeFileSync(`${spaced.at("wallet.key")} `, SECRET, { mode: 0o600 });
    writeFileSync(spaced.at("config.json"), JSON.stringify({ ...config, [key]: `${config[key]} ` }));
    // The same file under both names, so that only the space tells.
    if (key === "payerKeyFile") { rmSync(`${spaced.at("wallet.key")} `); linkSync(spaced.at("wallet.key"), `${spaced.at("wallet.key")} `); }
    cases.push(["config_unusable", spaced]);
  }
  const spacedConfig = world();
  copyFileSync(spacedConfig.at("config.json"), `${spacedConfig.at("config.json")} `);
  spacedConfig.options.configFile += " ";
  cases.push(["wrong_version", reclaim], ["config_unusable", spacedConfig]);
  cases.push(["other_wallet", copy], ["config_unusable", broken], ["wrong_version", noPackage], ["config_unusable", relative]);
  for (const [reason, w] of cases) assert.deepEqual(await startProtectChild(w.options), { ok: false, reason });
  await sleep(300);
  for (const [reason, w] of cases) assert.deepEqual(w.events(), [], reason);
});

test("the child gets the allowed variables only, no key, and a process group of its own", async () => {
  const w = world({}, { env: { VET402_SPEND_DIR: "/s", VET402_SPEND_RULES: "/r", VOUCH_MAX_PER_TX_USD: "2", VOUCH_PAYER_PRIVATE_KEY: SECRET, VET402_API_KEY: "k", NODE_OPTIONS: "--no-warnings", DATABASE_URL: "x" } });
  const child = await started(w);
  const [start] = w.events("start");
  // macOS adds this one to every process.
  const env = { ...start.env };
  delete env.__CF_USER_TEXT_ENCODING;
  assert.deepEqual(env, { HOME: w.at("."), PATH, VET402_SPEND_DIR: "/s", VET402_SPEND_RULES: "/r", VOUCH_MAX_PER_TX_USD: "2" });
  assert.deepEqual(start.argv, ["--config", w.at("config.json")]);
  assert.ok(!JSON.stringify(start).includes(SECRET));
  // Only the leader of a group can be found under its negative number.
  assert.doesNotThrow(() => process.kill(-child.pid, 0));
  assert.deepEqual(protectChildEnv({}), {});
  const ca = { NODE_EXTRA_CA_CERTS: "/ca.pem", NODE_USE_SYSTEM_CA: "1" };
  const proxy = { HTTPS_PROXY: "a", HTTP_PROXY: "b", NO_PROXY: "c", https_proxy: "d", http_proxy: "e", no_proxy: "f" };
  // Node uses the proxy variables only with NODE_USE_ENV_PROXY=1, and the child does what this server does.
  for (const flag of [undefined, "", "0", "true"]) assert.deepEqual(protectChildEnv({ ...ca, ...proxy, NODE_USE_ENV_PROXY: flag }), ca);
  assert.deepEqual(protectChildEnv({ ...ca, ...proxy, NODE_USE_ENV_PROXY: "1" }), { ...ca, ...proxy, NODE_USE_ENV_PROXY: "1" });
  await leaves(w, child);
});

test("the answers of the tools come back as they are, also side by side", async () => {
  const w = world();
  const child = await started(w);
  const args = { url: "https://seller.example/a", method: "GET" };
  const [order, quote, pay] = await Promise.all([child.call("protect_order", args), child.call("protect_quote", { ...args, max_usd: 1 }), child.call("protect_pay", args)]);
  assert.deepEqual([order.fault, quote.fault, pay.fault, pay.late], [null, null, null, null]);
  assert.deepEqual([readProtectOrder(order.answer).state, readProtectQuote(quote.answer, 1).kind, readProtectPay(pay.answer).state], ["none", "ok", "paid"]);
  assert.deepEqual(w.events("call")[0].args, args);
  assert.equal(child.alive(), true);
  await leaves(w, child);
  assert.deepEqual([child.alive(), (await child.call("protect_pay", args)).fault], [false, "exited"]);
  assert.equal(w.events("call").length, 3);
  assert.equal(w.events("exit")[0].code, 0);
});

test("an answer that is missing or cannot be read leaves the money open", async () => {
  const expected = {
    silent: "timeout", broken_line: "timeout", other_ids: "timeout",
    broken_text: "unreadable", text_not_object: "unreadable", no_result: "unreadable", two_blocks: "unreadable", rpc_error: "rpc_error", is_error: "rpc_error", die: "exited",
  };
  for (const [mode, fault] of Object.entries(expected)) {
    const w = world({ mode });
    const child = await started(w);
    const r = await child.call("protect_pay", {}, 400);
    assert.deepEqual([r.answer, r.fault], [NO_ANSWER, fault], mode);
    assert.deepEqual(readAs(r.answer), ["may_have_paid", "unread", "unclear"], mode);
    assert.equal(r.late !== null, fault === "timeout", mode);
    if (mode !== "die") assert.equal(running(child.pid), true, `${mode}: the child goes on`);
    await leaves(w, child);
    // A call that never gets its answer is settled when the child has gone.
    if (r.late !== null) assert.deepEqual(await r.late, { answer: NO_ANSWER, fault: "exited", late: null }, mode);
  }
});

test("two results for one id leave the money open", async () => {
  const w = world({ mode: "two_results" });
  const child = await started(w);
  const r = await child.call("protect_pay", {}, 400);
  const none = { state: "none", paymentInfoHash: null, other: null };
  assert.deepEqual([r.fault, readProtectPay(r.answer).state], ["unreadable", "may_have_paid"]);
  assert.equal(stateAfterProtectPay(readProtectPay(r.answer), none, "not_paid"), "may_have_paid");
  const second = await child.call("protect_order", {}, 400);
  assert.deepEqual([second.fault, w.events("call").length], ["unreadable", 1]);
  await leaves(w, child);
});

test("a late second result for one id poisons later calls", async () => {
  const w = world({ mode: "two_results_late" });
  const child = await started(w);
  const first = await child.call("protect_pay", {}, 400);
  assert.equal(first.fault, null);
  assert.equal(readProtectPay(first.answer).state, "ask");
  const calls = () => w.events("call").length;
  assert.equal(calls(), 1);
  await sleep(100);
  const before = calls();
  const second = await child.call("protect_order", {}, 400);
  assert.deepEqual([second.fault, readProtectPay(second.answer).state, calls()], ["unreadable", "may_have_paid", before]);
  await leaves(w, child);
});

test("arguments that cannot be turned into JSON leave the money open", async () => {
  const w = world();
  const child = await started(w);
  const r = await child.call("protect_pay", { n: 1n }, 400);
  assert.deepEqual([r.fault, readProtectPay(r.answer).state, r.late], ["unreadable", "may_have_paid", null]);
  assert.deepEqual(w.events("call"), []);
  await leaves(w, child);
});

test("a child that died is not used again, and a new one can be started", async () => {
  const w = world({ mode: "die" });
  const child = await started(w);
  const both = await Promise.all([child.call("protect_pay", {}), child.call("protect_order", {})]);
  assert.deepEqual(both.map((r) => r.fault), ["exited", "exited"]);
  assert.equal(child.alive(), false);
  const next = await started(w);
  assert.notEqual(next.pid, child.pid);
  await leaves(w, next);
});

test("what a child wrote just before it ended still counts", async () => {
  const w = world({ mode: "answer_then_die" });
  const child = await started(w);
  assert.equal(readProtectPay((await child.call("protect_pay", {})).answer).state, "paid");
  await leaves(w, child);
});

test("an answer after 50 seconds: the caller is told that it is open, the child goes on, and the answer is kept", async (t) => {
  assert.equal(PROTECT_CALL_TIMEOUT_MS, 50_000);
  const w = world({ mode: "late", ms: 600 });
  const child = await started(w);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let done = null;
  const call = child.call("protect_pay", {}).then((r) => (done = r));
  t.mock.timers.tick(49_999);
  await new Promise((r) => setImmediate(r));
  assert.equal(done, null);
  t.mock.timers.tick(1);
  await call;
  t.mock.timers.reset();
  assert.deepEqual([done.answer, done.fault], [NO_ANSWER, "timeout"]);
  assert.equal(running(child.pid), true);
  const late = await done.late;
  assert.deepEqual([readProtectPay(late.answer).state, late.fault], ["paid", null]);
  await leaves(w, child);
});

test("other lines on stdout, split characters and a request with the same id do not disturb an answer", async () => {
  const w = world({ mode: "noise" });
  const child = await started(w);
  for (let i = 0; i < 3; i++) {
    const r = await child.call("protect_pay", {});
    assert.deepEqual([r.fault, readProtectPay(r.answer).state, r.answer.body], [null, "paid", "売り手の文 ✓"]);
  }
  await leaves(w, child);
});

test("a child whose wallet, config or program was replaced gets no call", async () => {
  for (const file of ["wallet.key", "config.json", "vet402-protect.mjs", "package.json"]) {
    const w = world();
    const child = await started(w);
    assert.equal(child.unchanged(), true);
    // The same length, and a new file under the old name, as an editor or a restore makes it.
    writeFileSync(w.at("new"), readFileSync(w.at(file), "utf8").replace(/.$/s, "\n"));
    renameSync(w.at("new"), w.at(file));
    assert.equal(child.unchanged(), false, file);
    assert.deepEqual(await child.call("protect_pay", {}), { answer: NO_ANSWER, fault: "changed", late: null }, file);
    await leaves(w, child);
    assert.deepEqual(w.events("call"), [], file);
  }
  const during = world({ mode: "swap" });
  assert.deepEqual(await startProtectChild(during.options), { ok: false, reason: "changed" });
  await until("it leaves by itself", () => during.events("exit").length === 1);
  assert.deepEqual(during.events("call"), []);
});

test("a child that closed only its stdout is let go", async () => {
  const w = world({ mode: "closes_stdout" });
  const child = await started(w);
  assert.equal((await child.call("protect_pay", {})).fault, "exited");
  assert.equal(child.alive(), false);
  await until("it leaves without close()", () => !running(child.pid));
  assert.deepEqual([w.events("signal"), w.events("exit")[0].code], [[], 0]);
});

test("the value of a proxy variable is in no answer and in no output", async () => {
  const password = "proxy-password-5e5e";
  const env = { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: `http://u:${password}@proxy.example:8080` };
  const worlds = [{}, { mode: "rpc_error" }, { mode: "die" }, { says: "9.9.8" }, { mode: "swap" }].map((fake) => world(fake, { env }));
  worlds.push(world({}, { env, pkg: { version: "0.1.2" } }), world({}, { env, config: { payerKeyFile: "x" } }));
  for (const w of worlds) {
    const parent = spawn(process.execPath, [here("./helpers/protect-child-parent.mjs"), JSON.stringify(w.options)], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const s of [parent.stdout, parent.stderr]) s.on("data", (d) => { output += d; });
    assert.equal(await new Promise((r) => parent.on("close", r)), 0);
    assert.match(output, /"(ok|pid)":/);
    assert.ok(!output.includes(password), output);
  }
  // The child did get it.
  assert.equal(worlds[0].events("start")[0].env.HTTPS_PROXY, env.HTTPS_PROXY);
});

test("a line that is too long is dropped, and the next answer is read", async () => {
  const w = world({ mode: "too_long" });
  const child = await started(w);
  const [first, second] = [await child.call("protect_pay", {}, 1_500), await child.call("protect_pay", {})];
  assert.deepEqual([first.fault, second.fault], ["timeout", null]);
  await leaves(w, child);
});

test("a child that says another version, lacks a tool or does not answer gets no call and is left alone", async () => {
  for (const [reason, fake] of [["wrong_version", { says: "9.9.8" }], ["missing_tools", { without: "protect_order" }], ["missing_tools", { byTheClock: true }], ["not_started", { mode: "mute" }]]) {
    const w = world(fake);
    assert.deepEqual(await startProtectChild({ ...w.options, startTimeoutMs: 1_500 }), { ok: false, reason });
    await until("it leaves by itself", () => w.events("exit").length === 1);
    assert.deepEqual([w.events("call"), w.events("signal"), w.events("exit")[0].code], [[], [], 0], reason);
  }
  const gone = world();
  rmSync(gone.options.entry);
  symlinkSync(gone.at("nowhere.mjs"), gone.options.entry);
  assert.deepEqual(await startProtectChild(gone.options), { ok: false, reason: "not_started" });
});

test("a program that cannot be run, and a child that stops reading, are answers and no crash", async (t) => {
  const node = process.execPath;
  t.after(() => { process.execPath = node; });
  process.execPath = join(root, "no-such-program");
  assert.deepEqual(await startProtectChild(world().options), { ok: false, reason: "not_started" });
  process.execPath = node;
  const w = world({ mode: "deaf" });
  const child = await started(w);
  const first = child.call("protect_pay", {});
  await until("it stopped reading", () => w.events("deaf").length === 1);
  // More than the pipe holds, so it is still being written when the child ends.
  const second = child.call("protect_pay", { url: "x".repeat(4_000_000) });
  assert.deepEqual([(await first).fault, (await second).fault], ["exited", "exited"]);
  await leaves(w, child);
});

test("an idle child does not keep this server from ending", async () => {
  const w = world();
  const parent = spawn(process.execPath, [here("./helpers/protect-child-parent.mjs"), JSON.stringify(w.options), "idle"], { stdio: ["ignore", "ignore", "inherit"] });
  const code = await Promise.race([new Promise((r) => parent.on("exit", r)), sleep(4_000).then(() => "still there")]);
  if (code === "still there") parent.kill("SIGKILL");
  assert.equal(code, 0);
  await until("the child left", () => w.events("exit").length === 1);
});

test("closing lets a running call finish", async () => {
  const w = world({ mode: "late", ms: 400 });
  const child = await started(w);
  const call = child.call("protect_pay", {});
  await until("the call arrived", () => w.events("call").length === 1);
  child.close();
  assert.equal(child.alive(), false);
  // A new call is refused at once, while the first one still runs.
  assert.equal(await Promise.race([child.call("protect_order", {}).then((r) => r.fault), call.then(() => "too late")]), "exited");
  assert.equal(readProtectPay((await call).answer).state, "paid");
  assert.equal(w.events("call").length, 1);
  await leaves(w, child);
});

test("the child finishes its work after this server and its whole process group were killed", async () => {
  const w = world({ mode: "late", ms: 1_200 });
  const parent = spawn(process.execPath, [here("./helpers/protect-child-parent.mjs"), JSON.stringify(w.options)], { detached: true, stdio: ["ignore", "pipe", "inherit"] });
  await until("the call arrived", () => w.events("call").length === 1);
  process.kill(-parent.pid, "SIGKILL");
  await until("the server is gone", () => !running(parent.pid));
  assert.equal(w.events("finished").length, 0);
  await until("the child finished and left", () => w.events("exit").length === 1);
  assert.deepEqual([w.events("finished").length, w.events("signal"), w.events("exit")[0].code], [1, [], 0]);
});

test("no signal is sent anywhere in the module, and no tool uses it yet", () => {
  const src = readFileSync(here("../src/protect-child.ts"), "utf8").replace(/\/\*\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(src, /kill|SIGTERM|StdioClientTransport|AbortSignal|signal:/i);
  assert.doesNotMatch(readFileSync(here("../src/index.ts"), "utf8"), /protect-child|buy-route|VET402_BUY_ENTRY/);
});
