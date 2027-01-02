import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../examples/one-approval-goal/run-goal.mjs", import.meta.url));
const ANVIL = process.env.ANVIL_BIN ?? "anvil";
const found = spawnSync(ANVIL, ["--version"], { encoding: "utf8" });
const SKIP = found.error || found.status !== 0 ? `anvil unavailable (${ANVIL})` : false;
const o = { skip: SKIP, timeout: 300_000 };

async function run(env = {}) {
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  const [code, signal] = await once(child, "close");
  const lines = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { code, signal, err, lines, at: (step) => lines.filter((l) => l.step === step).at(-1) };
}

/** A chain and a folder that outlive the process that is killed. */
async function outside(t) {
  const dir = mkdtempSync(join(tmpdir(), "one-approval-example-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const free = net.createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const { port } = free.address();
  free.close();
  const anvil = spawn(ANVIL, ["--port", String(port), "--chain-id", "84532", "--silent"], { stdio: "ignore" });
  t.after(() => anvil.kill("SIGKILL"));
  return { ONE_APPROVAL_GOAL_DIR: dir, ONE_APPROVAL_GOAL_RPC: `http://127.0.0.1:${port}` };
}

const PAID_ONCE = { "shop1.example.com": 0, "shop2.example.com": 1, "shop3.example.com": 1 };

function finished(r) {
  assert.equal(r.code, 0, r.err || JSON.stringify(r.lines));
  const { owner, agent, shops, payments } = r.at("balances");
  assert.deepEqual([owner, agent, shops, payments], ["480000", "0", "20000", PAID_ONCE]);
  assert.deepEqual(r.at("goal").next, { next: "done", candidate_id: "shop3.example.com", spent_units: "20000", remaining_units: "20000" });
  assert.deepEqual(r.at("pull_after_revoke"), { step: "pull_after_revoke", refused: true, runner: "permit2_not_live", contract: "refused" });
  assert.deepEqual([r.at("purchase_sheet").outcome, r.at("purchase_sheet").paid_units], ["delivered", "10000"]);
}

test("one signature, three shops, one delivery, and no permission left", o, async () => {
  const r = await run();
  finished(r);
  assert.equal(r.at("signed").signatures, 1);
  assert.deepEqual(r.lines.filter((l) => l.step === "revoke").map((l) => l.kind), ["call", "done"], "something was left to take back");
});

for (const kill of ["the owner has signed", "shop2.example.com is paid", "shop3.example.com money is pulled"]) {
  test(`killed when ${kill}: the next run finishes and pays no shop twice`, o, async (t) => {
    const env = await outside(t);
    const cut = await run({ ...env, ONE_APPROVAL_GOAL_KILL: kill });
    assert.equal(cut.signal, "SIGKILL", cut.err);
    const r = await run(env);
    assert.equal(r.at("resumed") !== undefined, kill !== "the owner has signed");
    finished(r);
  });
}

test("killed while shop2 takes the money: a person is asked, and no other shop is paid", o, async (t) => {
  const env = await outside(t);
  assert.equal((await run({ ...env, ONE_APPROVAL_GOAL_KILL: "shop2.example.com took the money" })).signal, "SIGKILL");
  for (let i = 0; i < 2; i++) {
    const r = await run(env);
    assert.equal(r.code, 3, r.err);
    assert.deepEqual(r.at("goal").next, { next: "ask_human", reason: "attempt_unknown", spent_units: "10000", remaining_units: "30000" });
    assert.deepEqual(r.at("balances").payments, { ...PAID_ONCE, "shop3.example.com": 0 });
  }
});
