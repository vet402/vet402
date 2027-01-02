import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ledgerFileStore } from "../dist/hire-by-name/store-file.js";

const SCRIPT = fileURLToPath(new URL("../../../examples/hire-by-name/run-hire.mjs", import.meta.url));
const dist = (f) => JSON.stringify(new URL(`../dist/hire-by-name/${f}`, import.meta.url).href);

const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hire-by-name-file-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
async function node(args, env = {}) {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const [code, signal] = await once(child, "close");
  const lines = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { code, signal, err, lines, at: (step) => lines.filter((l) => l.step === step).at(-1) };
}
const example = (dir, kill) => node([SCRIPT], { HIRE_BY_NAME_DIR: dir, ...(kill ? { HIRE_BY_NAME_KILL: kill } : {}) });
const END = { step: "ledger", left_of_the_limit: "600000", left_of_the_hired_one: "100000", radar: "committed", match: true };

test("the example: two hires fit, one is too much, one changed its address, one signature", async (t) => {
  const r = await example(folder(t));
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines.filter((l) => l.step === "hire").map((l) => [l.name, l.ok, l.reason, l.signed]), [
    ["host:weather.example.com", true, undefined, undefined],
    ["host:radar.example.com", true, undefined, undefined],
    ["host:maps.example.com", false, "child_budget_exceeded", false],
    ["host:alerts.example.com", true, undefined, undefined],
  ]);
  assert.deepEqual(r.lines.filter((l) => l.step === "before_signing").map((l) => [l.name, l.ok, l.reason, l.released]), [
    ["host:alerts.example.com", false, "payee_changed", true],
    ["host:radar.example.com", true, undefined, undefined],
  ]);
  assert.equal(r.lines.filter((l) => l.step === "signed").length, 1);
  assert.deepEqual(r.at("ledger"), END);
});

for (const [kill, code, state, signs] of [
  ["before the signature is allowed", 0, "committed", 1],
  ["signature written", 0, "committed", 0],
  ["signed, and nothing written", 3, "unknown", 0],
]) {
  test(`killed when ${kill}: no second signature, and the limit still counts it`, async (t) => {
    const dir = folder(t);
    assert.equal((await example(dir, kill)).signal, "SIGKILL");
    for (const signsNow of [signs, 0]) {
      const r = await example(dir);
      assert.equal(r.code, code, r.err);
      assert.equal(r.lines.filter((l) => l.step === "signed").length, signsNow);
      assert.deepEqual(r.at("ledger"), { ...END, radar: state });
    }
  });
}

for (const [what, text] of [["half a file", "{"], ["a signature for something else", JSON.stringify(`0x${"11".repeat(65)}`)]]) {
  test(`${what} where the signature should be: a person decides, also later`, async (t) => {
    const dir = folder(t);
    assert.equal((await example(dir, "signature written")).signal, "SIGKILL");
    const good = readFileSync(join(dir, "signature.json"), "utf8");
    writeFileSync(join(dir, "signature.json"), text);
    for (const later of [text, good]) {
      const r = await example(dir);
      assert.deepEqual([r.code, r.at("signed"), r.at("ledger").radar], [3, undefined, "unknown"], r.err);
      writeFileSync(join(dir, "signature.json"), later === text ? good : text);
    }
  });
}

test("a folder whose first run never wrote its hires, or wrote half of them, is not used again", async (t) => {
  for (const [left, error] of [[null, /Start in a new folder/], ["{", /hires\.json cannot be read/]]) {
    const dir = folder(t);
    await example(dir);
    rmSync(join(dir, "hires.json"));
    if (left !== null) writeFileSync(join(dir, "hires.json"), left);
    const r = await example(dir);
    assert.equal(r.code, 1);
    assert.match(r.err, error);
    assert.deepEqual(r.lines.filter((l) => ["hire", "signed"].includes(l.step)), []);
  }
});

const LEDGER = { v: 1, rev: 1, root: { mandate_id: "m", cap_atomic: "100", expires_at_ms: Date.now() + 86_400_000 }, holds: {} };

test("two processes that each take 60 of 100 at once: one gets it, every time", async (t) => {
  // Both say that they are ready, and start on the same word.
  const code = `
    import { openSubcontract } from ${dist("open-subcontract.js")};
    import { ledgerFileStore } from ${dist("store-file.js")};
    const [root, slot, now] = process.argv.slice(1);
    const s = { canonical_id: "host:a.example.com", url: "https://a.example.com/v1", network: "eip155:84532", asset: "0x${"11".repeat(20)}", pay_to: "0x${"22".repeat(20)}" };
    console.log("ready");
    for await (const n of process.stdin) for (const round of String(n).trim().split("\\n")) {
      const r = await openSubcontract({ store: ledgerFileStore({ folder: root + "/" + round, mandateId: "m" }), parent: "root", request_id: "r-" + slot, amount_atomic: "60", name: s.canonical_id, seen: { registered: [s], live: s } }, { now_ms: Number(now), revocation: "active" });
      console.log(r.ok ? "ok" : r.reason);
    }`;
  const root = folder(t);
  // One clock for both: a hold from a millisecond later than the call reads as a wrong clock.
  const now = String(Date.now());
  const both = ["a", "b"].map((slot) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, root, slot, now], { stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    const lines = child.stdout.setEncoding("utf8")[Symbol.asyncIterator]();
    return { child, next: async () => (await lines.next()).value.trim() };
  });
  assert.deepEqual(await Promise.all(both.map((b) => b.next())), ["ready", "ready"]);
  for (let round = 0; round < 40; round++) {
    await ledgerFileStore({ folder: join(root, String(round)), mandateId: "m" }).compareAndSwap(0, LEDGER);
    for (const b of both) b.child.stdin.write(`${round}\n`);
    assert.deepEqual((await Promise.all(both.map((b) => b.next()))).sort(), ["ok", "parent_budget_exceeded"], `round ${round}`);
  }
});

test("the store: one writer for each revision, and a file it cannot trust is an error", async (t) => {
  const dir = folder(t);
  const store = ledgerFileStore({ folder: dir, mandateId: "m" });
  assert.equal(await store.read(), null);
  assert.equal(await store.compareAndSwap(0, LEDGER), true);
  assert.equal(await store.compareAndSwap(0, LEDGER), false, "a second first ledger");
  assert.deepEqual(await store.read(), LEDGER);
  const other = { ...LEDGER, root: { ...LEDGER.root, mandate_id: "other" } };
  for (const next of [{ ...LEDGER, rev: 3 }, { ...other, rev: 2 }, { ...LEDGER, rev: 2, holds: null }]) await assert.rejects(store.compareAndSwap(1, next), /store_row_invalid/);
  assert.deepEqual(await store.read(), LEDGER);
  assert.throws(() => ledgerFileStore({ folder: dir, mandateId: "" }), /mandate_id_invalid/);
  const file = (at) => join(at, `${createHash("sha256").update("m").digest("hex")}.1.json`);
  assert.deepEqual(JSON.parse(readFileSync(file(dir), "utf8")), LEDGER);
  for (const [i, text] of ["", "{", "null", JSON.stringify({ ...LEDGER, rev: 2 }), JSON.stringify(other), JSON.stringify({ ...LEDGER, v: 2 })].entries()) {
    const at = join(dir, `bad-${i}`);
    mkdirSync(at);
    writeFileSync(file(at), text);
    await assert.rejects(ledgerFileStore({ folder: at, mandateId: "m" }).read(), /JSON|store_row_invalid/, text);
  }
});
