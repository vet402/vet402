import "./_fresh-guard.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeFunctionData, parseAbi } from "viem";
import { termsId, validateTerms } from "../dist/one-approval/terms.js";
import { BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_USDC, PERMIT2_ADDRESS } from "../dist/one-approval/constants.js";
import { runGoalStep, readAttempt, goalFileStore, networkForTerms } from "../dist/one-approval/goal-run.js";

const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SPENDER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const pay = (n) => `0x${String(n).repeat(40)}`;
const url = (n) => `https://shop-${n}.example/x`;
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const END = NOW + 86_400_000;
const TERMS = validateTerms({ owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "30000", expires_at_ms: END, purpose: "goal test" }, NOW).terms;
const NET = networkForTerms(TERMS);
const GOAL = { id: "goal-1", network: NET, token: BASE_SEPOLIA_USDC, total_units: "30000", max_per_call_units: "10000", max_attempts: 3, deadline_ms: END };
const cand = (n, o = {}) => ({ id: `c${n}`, pay_to: pay(n), url: url(n), network: NET, token: BASE_SEPOLIA_USDC, price_units: "10000", refundable: true, verdict: "ALLOW", ...o });
const ABI = parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)", "function transfer(address to, uint256 amount) returns (bool)"]);
const here = dirname(fileURLToPath(import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), "goal-run-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let folders = 0;
const folder = () => join(ROOT, `f${++folders}`);

const ID = (n) => JSON.stringify([GOAL.id, `c${n}`]);

/** One chain, its shops and the three stores in memory. `gate` sees every call to the outside. */
function world(over = {}) {
  const w = {
    goals: new Map(), jobs: new Map(), hints: new Map(), txs: [], log: [],
    owner: 50_000n, agent: 0n, shops: new Map(),
    /** What each shop does: delivers, answers with something else, refuses before it is paid, or leaves the payment open. */
    shop: {}, list: [cand(1), cand(2)], receipt: () => "success", gate: (_name, run) => run(), ...over,
  };
  const call = (name, run) => (...args) => w.gate(name, async () => run(...args));
  const store = (rows, idOf) => ({
    read: async (id) => structuredClone(rows.get(id) ?? null),
    swap: async (rev, next) => {
      if ((rows.get(idOf(next))?.rev ?? null) !== rev) return false;
      rows.set(idOf(next), structuredClone(next));
      return true;
    },
  });
  const g = store(w.goals, (r) => r.goal.id);
  const j = store(w.jobs, (r) => r.job.id);
  const moved = () => w.txs.filter((t) => t.pull && t.ok).reduce((n, t) => n + t.units, 0n);
  w.input = (o = {}) => ({
    terms: TERMS, goal: GOAL,
    goalStore: { read: call("goal.read", g.read), compareAndSwap: call("goal.write", g.swap) },
    jobStore: {
      read: call("job.read", j.read), compareAndSwap: call("job.write", j.swap),
      others: call("job.others", (id) => ({ spentUnits: [...w.jobs.values()].filter((r) => r.job.id !== id && r.pull.phase === "confirmed" && r.returned.phase !== "confirmed").reduce((n, r) => n + r.job.units, 0n), inFlight: false })),
    },
    delivery: { read: call("hint.read", (id) => w.hints.get(id) ?? null) },
    chain: {
      readAllowances: call("chain.allowances", () => ({ permit2Amount: 30_000n - moved(), permit2ExpirationSec: BigInt(END / 1000), erc20AllowanceToPermit2: 30_000n, ownerBalance: w.owner })),
      send: call("chain.send", ({ data }) => {
        const { functionName, args } = decodeFunctionData({ abi: ABI, data });
        const pull = functionName === "transferFrom";
        const units = pull ? args[2] : args[1];
        const ok = w.receipt(w.txs.length, pull) !== "reverted";
        if (ok) { w.owner += pull ? -units : units; w.agent += pull ? units : -units; }
        w.log.push(pull ? "pull" : "return");
        w.txs.push({ pull, units, ok });
        return `0x${String(w.txs.length).padStart(64, "0")}`;
      }),
      receiptOf: call("chain.receipt", (tx) => w.receipt(Number(tx) - 1, w.txs[Number(tx) - 1].pull)),
      movedUnits: call("chain.moved", (tx) => w.txs[Number(tx) - 1].units),
    },
    seller: {
      pay: call("shop.pay", (job) => {
        const does = w.shop[job.pay_to] ?? "delivered";
        w.log.push(`pay ${job.pay_to[2]}`);
        if (does === "refused") return { state: "rejected_before_send" };
        w.agent -= job.units;
        w.shops.set(job.pay_to, (w.shops.get(job.pay_to) ?? 0n) + job.units);
        if (does === "open") return { state: "unknown" };
        if (does !== "no hint") w.hints.set(job.id, { state: does });
        return { state: "settled", ref: "r" };
      }),
    },
    candidates: call("list.read", () => w.list),
    ...o,
  });
  w.step = (nowMs = NOW, o) => runGoalStep(w.input(o), { nowMs });
  /** Calls until the answer is not `continue`, as a caller does. */
  w.run = async (nowMs = NOW) => {
    for (let i = 0; i < 40; i++) {
      const r = await w.step(nowMs);
      if (!r.ok || r.next.next !== "continue") return r;
    }
    throw new Error("the goal never ends");
  };
  w.total = () => w.owner + w.agent + [...w.shops.values()].reduce((a, b) => a + b, 0n);
  return w;
}

test("the first shop delivers: one pull, one payment, done with what it cost", async () => {
  const w = world();
  const r = await w.run();
  assert.deepEqual(r.next, { next: "done", candidate_id: "c1", spent_units: "10000", remaining_units: "20000" });
  assert.deepEqual(w.log, ["pull", "pay 1"]);
});

test("one call sends at most one thing", async () => {
  const w = world({ shop: { [pay(1)]: "refused" } });
  for (let i = 0, before = 0; i < 20; i++, before = w.log.length) {
    await w.step();
    assert.ok(w.log.length - before <= 1);
  }
  assert.deepEqual(w.log, ["pull", "pay 1", "return", "pull", "pay 2"]);
});

test("A: the next shop is not written before the money of a shop that refused is back with the owner", async () => {
  const w = world({ shop: { [pay(1)]: "refused" }, receipt: (_n, pull) => (pull ? "success" : w.back) , back: "not_found" });
  const waiting = await w.run();
  assert.equal(waiting.next.next, "wait");
  assert.equal(w.goals.get(GOAL.id).attempts.length, 1);
  assert.deepEqual(w.log, ["pull", "pay 1", "return"]);
  w.back = "success";
  assert.equal((await w.run()).next.candidate_id, "c2");
  assert.deepEqual(w.log, ["pull", "pay 1", "return", "pull", "pay 2"]);
});

test("A: an open payment, or a paid answer nobody judged, asks a person and never pays the next shop", async () => {
  for (const does of ["open", "no hint", "something else"]) {
    const w = world({ shop: { [pay(1)]: does } });
    for (let i = 0; i < 3; i++) {
      const r = await w.run();
      assert.deepEqual([r.next.next, r.next.reason], ["ask_human", "attempt_unknown"], does);
    }
    assert.deepEqual(w.log, ["pull", "pay 1"], does);
  }
});

test("a pull without a receipt waits and is not sent again, and one that reverted moves on to the next shop", async () => {
  let receipt = "not_found";
  const w = world({ receipt: (n) => (n === 0 ? receipt : "success") });
  assert.deepEqual([(await w.run()).next.next, (await w.run()).next.next], ["wait", "wait"]);
  assert.deepEqual(w.log, ["pull"]);
  const v = world({ receipt: (n) => (n === 0 ? "reverted" : "success") });
  const r = await v.run();
  assert.deepEqual([r.next.next, r.next.candidate_id, r.next.spent_units], ["done", "c2", "10000"]);
  assert.deepEqual(v.log, ["pull", "pull", "pay 2"]);
});

test("a return that reverted stops the loop for a person, and a later call sends it again", async () => {
  const w = world({ shop: { [pay(1)]: "refused" }, receipt: (n) => (n === 1 ? "reverted" : "success") });
  assert.deepEqual((await w.run()).next, { next: "ask_human", reason: "return_failed" });
  assert.equal((await w.run()).next.candidate_id, "c2");
  assert.deepEqual(w.log, ["pull", "pay 1", "return", "return", "pull", "pay 2"]);
});

// Every call to the outside, in order, dies once: before it has an effect, and after it.
for (const [name, shop, paid] of [
  ["delivers", {}, ["1"]],
  ["refuses, then the second delivers", { [pay(1)]: "refused" }, ["2"]],
  ["is paid and does not deliver, then the second delivers", { [pay(1)]: "not_delivered" }, ["1", "2"]],
]) {
  test(`B: the first shop ${name}: a crash at any call never pays a shop twice`, async () => {
    let calls = 0;
    const list = [cand(1, { refundable: false }), cand(2, { refundable: false })];
    const whole = world({ shop, list, gate: (_n, run) => (calls++, run()) });
    assert.equal((await whole.run()).next.next, "done");
    assert.ok(calls > 20);
    let finished = 0;
    for (let die = 0; die < calls; die++) {
      for (const effect of [false, true]) {
        let n = 0;
        let dead = "";
        const w = world({ shop, list, gate: async (call, run) => {
          if (dead) throw new Error("this process is dead");
          if (n++ !== die) return run();
          if (effect) await run();
          dead = call;
          throw new Error("crash");
        } });
        await w.run();
        const at = `${die} ${dead} ${effect ? "after" : "before"}`;
        assert.notEqual(dead, "", at);
        w.gate = (_name, run) => run();
        const r = await w.run();
        for (const p of ["pay 1", "pay 2"]) assert.ok(w.log.filter((l) => l === p).length <= 1, at);
        for (const s of w.shops.keys()) assert.ok(paid.includes(s[2]), at);
        assert.equal(w.total(), 50_000n, at);
        // Every pull that went through is either paid to a shop or given back, except one that a person has to look at.
        const kept = w.txs.filter((t) => t.pull && t.ok).length - w.txs.filter((t) => !t.pull && t.ok).length;
        assert.ok(kept <= w.log.filter((l) => l.startsWith("pay")).length + (r.next?.next === "done" ? 0 : 1), at);
        assert.ok(w.txs.filter((t) => t.pull).length <= paid.length + (shop[pay(1)] === "refused" ? 1 : 0), at);
        // A call that may or may not have gone out is the only reason not to finish.
        if (r.next?.next === "done") finished++;
        else assert.deepEqual([r.next?.next, r.next?.reason], ["ask_human", "attempt_unknown"], at);
        if (!/^(chain.send|shop.pay|job.write)$/.test(dead)) assert.equal(r.next.next, "done", at);
      }
    }
    assert.ok(finished > calls);
  });
}

// The answer of an earlier shop can be read differently later, for example after a person looked at it.
test("A: when an earlier shop turns out to have delivered, or is no longer known, the next shop is not paid", async () => {
  const list = [cand(1, { refundable: false }), cand(2, { refundable: false })];
  const started = async (steps) => {
    const w = world({ list, shop: { [pay(1)]: "not_delivered" } });
    while (w.goals.get(GOAL.id)?.attempts.length !== 2) await w.step();
    for (let i = 0; i < steps; i++) await w.step();
    return w;
  };
  const sure = await started(0);
  sure.hints.set(ID(1), { state: "delivered" });
  assert.deepEqual((await sure.run()).next, { next: "done", candidate_id: "c1", spent_units: "10000", remaining_units: "20000" });
  assert.deepEqual((await sure.run()).next.candidate_id, "c1");
  for (const hint of [null, { state: "unknown" }]) {
    const w = await started(0);
    w.hints.set(ID(1), hint);
    assert.deepEqual([(await w.run()).next.reason, w.log], ["attempt_unknown", ["pull", "pay 1"]]);
  }
  const pulled = await started(2);
  assert.equal(pulled.jobs.get(ID(2)).pull.phase, "confirmed");
  pulled.hints.set(ID(1), { state: "delivered" });
  assert.deepEqual([(await pulled.run()).next, pulled.log], [{ next: "ask_human", reason: "earlier_attempt_changed" }, ["pull", "pay 1", "pull"]]);
  assert.equal(pulled.goals.get(GOAL.id).finished, null);
  assert.equal((await (await started(0)).run()).next.candidate_id, "c2");
});

test("A: when finished was written while a pull was still open, the next call returns that money before done", async () => {
  const w = world({
    list: [cand(1, { refundable: false }), cand(2, { refundable: false })],
    shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" },
  });
  while (!w.log.includes("pay 2")) await w.step();
  w.hints.set(ID(1), { state: "delivered" });
  const goal = structuredClone(w.goals.get(GOAL.id));
  goal.finished = { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" };
  w.goals.set(GOAL.id, goal);
  assert.equal(w.agent, 10_000n);
  assert.deepEqual((await w.step()).next, { next: "continue" });
  assert.deepEqual((await w.run()).next, { next: "done", candidate_id: "c1", spent_units: "10000", remaining_units: "20000" });
  assert.equal(w.agent, 0n);
  assert.deepEqual(w.log, ["pull", "pay 1", "pull", "pay 2", "return"]);
});

test("A: two concurrent steps after finished was written still return the orphan pull", async () => {
  const w = world({
    list: [cand(1, { refundable: false }), cand(2, { refundable: false })],
    shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" },
  });
  while (!w.log.includes("pay 2")) await w.step();
  w.hints.set(ID(1), { state: "delivered" });
  const goal = structuredClone(w.goals.get(GOAL.id));
  goal.finished = { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" };
  w.goals.set(GOAL.id, goal);
  await Promise.all([w.step(), w.step()]);
  assert.equal(w.agent, 0n);
  assert.deepEqual((await w.run()).next, { next: "done", candidate_id: "c1", spent_units: "10000", remaining_units: "20000" });
});

test("A: a closed goal waits for a pull without a receipt, then hands the pulled money to a person, and pays nobody", async () => {
  let receipt = "not_found";
  const w = world({ list: [cand(1, { refundable: false }), cand(2, { refundable: false })], shop: { [pay(1)]: "not_delivered" }, receipt: (n) => (n === 1 ? receipt : "success") });
  while (w.log.length < 3) await w.step();
  assert.deepEqual(w.log, ["pull", "pay 1", "pull"]);
  const goal = structuredClone(w.goals.get(GOAL.id));
  w.goals.set(GOAL.id, { ...goal, finished: { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" } });
  assert.deepEqual((await w.step()).next, { next: "wait", until_ms: END, why: "in_flight" });
  assert.deepEqual((await w.step(END)).next, { next: "ask_human", reason: "attempt_late" });
  receipt = "success";
  assert.deepEqual((await w.run()).next, { next: "ask_human", reason: "earlier_attempt_changed" });
  assert.deepEqual((await w.run()).next, { next: "ask_human", reason: "earlier_attempt_changed" });
  assert.deepEqual(w.log, ["pull", "pay 1", "pull"]);
});

test("A: a closed goal with two open transfers: one without a receipt does not hold back the money another shop refused", async () => {
  // The first shop's pull has no receipt, and the second shop refused after its pull.
  const list = [cand(1, { refundable: false }), cand(2, { refundable: false })];
  const w = world({ list, shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" }, lost: "success", receipt: (n) => (n === 0 ? w.lost : "success") });
  while (!w.log.includes("pay 2")) await w.step();
  const job = w.jobs.get(ID(1));
  w.jobs.set(ID(1), { ...job, pull: { phase: "sent", tx: job.pull.tx, units: null }, pay: { phase: "none", ref: null } });
  w.lost = "not_found";
  w.goals.set(GOAL.id, { ...structuredClone(w.goals.get(GOAL.id)), finished: { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" } });
  assert.deepEqual((await w.run(END)).next, { next: "ask_human", reason: "attempt_late" });
  assert.deepEqual([w.log, w.agent], [["pull", "pay 1", "pull", "pay 2", "return"], 0n]);
});

for (const [what, change] of [
  ["a return whose transaction is not known", { returned: { phase: "unknown", tx: null } }],
  ["a payment that nobody can tell", { pay: { phase: "unknown", ref: null } }],
]) {
  test(`A: a closed goal with ${what} asks a person and sends nothing`, async () => {
    const w = world({ list: [cand(1, { refundable: false }), cand(2, { refundable: false })], shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" } });
    while (!w.log.includes("pay 2")) await w.step();
    w.jobs.set(ID(2), { ...w.jobs.get(ID(2)), ...change });
    w.goals.set(GOAL.id, { ...structuredClone(w.goals.get(GOAL.id)), finished: { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" } });
    for (const now of [NOW, END]) assert.deepEqual((await w.step(now)).next, { next: "ask_human", reason: "attempt_unknown" });
    assert.deepEqual(w.log, ["pull", "pay 1", "pull", "pay 2"]);
  });
}

test("A: a closed goal whose return reverted asks a person, and a later call sends it again before done", async () => {
  const w = world({ list: [cand(1, { refundable: false }), cand(2, { refundable: false })], shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" }, receipt: (n) => (n === 2 ? "reverted" : "success") });
  while (!w.log.includes("pay 2")) await w.step();
  w.goals.set(GOAL.id, { ...structuredClone(w.goals.get(GOAL.id)), finished: { candidate_id: "c1", spent_units: "10000", remaining_units: "20000" } });
  assert.deepEqual((await w.run()).next, { next: "ask_human", reason: "return_failed" });
  assert.equal(w.agent, 10_000n);
  assert.equal((await w.run()).next.next, "done");
  assert.deepEqual([w.log, w.agent], [["pull", "pay 1", "pull", "pay 2", "return", "return"], 0n]);
});

test("A: money that the second shop refused still goes back when the first turns out to have delivered, and only then the goal is done", async () => {
  const w = world({ list: [cand(1, { refundable: false }), cand(2, { refundable: false })], shop: { [pay(1)]: "not_delivered", [pay(2)]: "refused" }, receipt: (n) => (n === 2 ? w.back : "success"), back: "not_found" });
  while (!w.log.includes("pay 2")) await w.step();
  w.hints.set(ID(1), { state: "delivered" });
  assert.deepEqual((await w.run()).next, { next: "wait", until_ms: END, why: "in_flight" });
  assert.deepEqual((await w.run(END)).next, { next: "ask_human", reason: "attempt_late" });
  w.back = "success";
  assert.deepEqual((await w.run()).next, { next: "done", candidate_id: "c1", spent_units: "10000", remaining_units: "20000" });
  assert.deepEqual([w.log, w.agent], [["pull", "pay 1", "pull", "pay 2", "return"], 0n]);
});

test("A: an earlier shop that may still refund keeps the next shop from being paid", async () => {
  const w = world({ list: [cand(1, { refundable: false }), cand(2, { refundable: false })], shop: { [pay(1)]: "not_delivered" } });
  while (w.goals.get(GOAL.id)?.attempts.length !== 2) await w.step();
  w.goals.get(GOAL.id).attempts[0].refundable = true;
  assert.deepEqual([(await w.run()).next.reason, w.log], ["refund_unknown", ["pull", "pay 1"]]);
});

for (const [name, refuses, want] of [["the shop is paid once", false, "pull\npay 1\n"], ["a shop that refuses is followed by one payment to the next", true, "pull\npay 1\nreturn\npull\npay 2\n"]])
test(`C: four processes work on one goal in one folder and ${name}`, async () => {
  const [jobs, goals, dir] = [folder(), folder(), folder()];
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "pays.log");
  writeFileSync(log, "");
  const child = join(dir, "child.mjs");
  const dist = (f) => JSON.stringify(pathToFileURL(join(here, `../dist/one-approval/${f}.js`)).href);
  const raw = { owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "30000", expires_at_ms: END, purpose: "goal test" };
  writeFileSync(child, `
import { appendFileSync } from "node:fs";
import { runGoalStep, goalFileStore } from ${dist("goal-run")};
import { fileStore } from ${dist("store-file")};
import { validateTerms } from ${dist("terms")};
const terms = validateTerms(${JSON.stringify(raw)}, ${NOW}).terms;
const at = { termsId: ${JSON.stringify(termsId(TERMS))} };
const note = (what) => appendFileSync(${JSON.stringify(log)}, what + "\\n");
const input = { terms, goal: ${JSON.stringify(GOAL)}, candidates: async () => ${JSON.stringify(refuses ? [cand(1), cand(2)] : [cand(1)])},
  goalStore: goalFileStore({ folder: ${JSON.stringify(goals)}, ...at }), jobStore: fileStore({ folder: ${JSON.stringify(jobs)}, ...at }),
  delivery: { read: async () => ({ state: "delivered" }) },
  chain: { readAllowances: async () => ({ permit2Amount: 30000n, permit2ExpirationSec: ${END / 1000}n, erc20AllowanceToPermit2: 30000n, ownerBalance: 50000n }),
    send: async ({ data }) => { note(data.startsWith("0xa9059cbb") ? "return" : "pull"); return "0x" + "1".repeat(64); }, receiptOf: async () => "success", movedUnits: async () => 10000n },
  seller: { pay: async (job) => { note("pay " + job.pay_to[2]); await new Promise((r) => setTimeout(r, 50)); return ${refuses} && job.pay_to[2] === "1" ? { state: "rejected_before_send" } : { state: "settled", ref: "r" }; } } };
const until = Date.now() + 20000;
while (Date.now() < until) {
  const r = await runGoalStep(input, { nowMs: ${NOW} });
  if (r.ok && r.next.next === "done") process.exit(0);
  await new Promise((r) => setTimeout(r, 5));
}
process.exit(1);
`);
  const codes = await Promise.all([1, 2, 3, 4].map(() => new Promise((done, fail) => spawn(process.execPath, [child], { stdio: "ignore" }).on("close", done).on("error", fail))));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(readFileSync(log, "utf8"), want);
});

test("D: a payment that delivered nothing counts as spent, so the budget ends before the shops do", async () => {
  const list = [1, 2, 3, 4].map((n) => cand(n, { refundable: false }));
  const goal = { ...GOAL, total_units: "25000", max_attempts: 9 };
  const w = world({ list, shop: Object.fromEntries(list.map((c) => [c.pay_to, "not_delivered"])) });
  const step = w.step;
  w.step = (now) => step(now, { goal });
  const r = await w.run();
  assert.deepEqual(r.next, { next: "stop", reason: "budget", spent_units: "20000", remaining_units: "5000" });
  assert.deepEqual(w.log, ["pull", "pay 1", "pull", "pay 2"]);
});

test("D: a shop over the cap of one call is left out", async () => {
  const w = world({ list: [cand(1, { price_units: "10001" }), cand(2)] });
  assert.equal((await w.run()).next.candidate_id, "c2");
});

test("D: a shop that is paid, gives nothing and may refund asks a person first", async () => {
  const w = world({ shop: { [pay(1)]: "not_delivered" } });
  assert.deepEqual([(await w.run()).next.reason, w.log], ["refund_unknown", ["pull", "pay 1"]]);
});

test("D: after the deadline nothing new is pulled or paid, and refused money still goes back", async () => {
  const goal = { ...GOAL, deadline_ms: NOW + 1000 };
  const late = NOW + 1000;
  const of = (o) => { const w = world(o); const step = w.step; w.step = (now) => step(now, { goal }); return w; };

  const written = of();
  await written.step(NOW);
  assert.deepEqual((await written.run(late)).next, { next: "stop", reason: "deadline" });
  assert.deepEqual(written.log, []);

  const pulled = of();
  for (let i = 0; i < 3; i++) await pulled.step(NOW);
  assert.equal(pulled.jobs.get(ID(1)).pull.phase, "confirmed");
  const r = await pulled.run(late);
  assert.deepEqual([r.next.next, r.next.reason, pulled.log], ["ask_human", "attempt_late", ["pull"]]);

  const refused = of({ shop: { [pay(1)]: "refused" } });
  while (!refused.log.includes("pay 1")) await refused.step(NOW);
  assert.deepEqual((await refused.run(late)).next.reason, "deadline");
  assert.deepEqual([refused.log, refused.owner], [["pull", "pay 1", "return"], 50_000n]);
});

test("E: a shop that was started keeps its URL, payee and price when the list changes", async () => {
  const w = world();
  await w.step();
  w.list = [cand(1, { url: "https://other.example/x", pay_to: pay(7), price_units: "1" }), cand(9)];
  assert.equal((await w.run()).next.candidate_id, "c1");
  const { job } = w.jobs.get(ID(1));
  assert.deepEqual([job.url, job.pay_to, job.units], [url(1), pay(1), 10000n]);
});

test("E: another approval, another goal under the same id, or a goal in another token or chain sends nothing", async () => {
  const other = validateTerms({ owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "29999", expires_at_ms: END, purpose: "goal test" }, NOW).terms;
  const w = world();
  await w.step();
  for (const [change, reason] of [
    [{ terms: other }, "terms_changed"],
    [{ goal: { ...GOAL, total_units: "29999" } }, "goal_changed"],
    [{ goal: { ...GOAL, token: pay(5) } }, "goal_terms_mismatch"],
    [{ goal: { ...GOAL, network: "eip155:8453" } }, "goal_terms_mismatch"],
    [{ goal: { ...GOAL, max_attempts: 0 } }, "goal_invalid"],
  ]) assert.deepEqual(await w.step(NOW, change), { ok: false, reason });
  assert.deepEqual(w.log, []);
});

test("F: what cannot be read stops with a name and sends nothing", async () => {
  const broken = (name) => world({ gate: (call, run) => (call === name ? Promise.reject(new Error("x")) : run()) });
  for (const [name, reason] of [["goal.read", "goal_store_unreadable"], ["goal.write", "goal_store_unreadable"], ["list.read", "candidates_unreadable"], ["job.read", "store_unreadable"]]) {
    const w = broken(name);
    assert.deepEqual([await w.run(), w.log], [{ ok: false, reason }, []], name);
  }
  assert.deepEqual(await world({ list: null }).run(), { ok: false, reason: "candidates_unreadable" });

  const w = world();
  await w.step();
  const good = w.goals.get(GOAL.id);
  const row = good.attempts[0];
  for (const bad of [{ ...good, extra: 1 }, { ...good, v: 2 }, { ...good, attempts: [{ ...row, job_id: "x" }] }, { ...good, attempts: [row, row] }, { ...good, attempts: [{ ...row, price_units: "0" }] }, { ...good, finished: { candidate_id: "c9", spent_units: "0", remaining_units: "0" } }]) {
    w.goals.set(GOAL.id, bad);
    assert.deepEqual(await w.step(), { ok: false, reason: "goal_record_invalid" });
  }
  assert.deepEqual(w.log, []);
});

test("F: a delivery note that cannot be read after the payment pays nobody else, and the goal ends once it can be read", async () => {
  const w = world({ gate: (call, run) => (call === "hint.read" ? Promise.reject(new Error("x")) : run()) });
  assert.deepEqual(await w.run(), { ok: false, reason: "delivery_unreadable" });
  w.gate = (_n, run) => run();
  assert.deepEqual([(await w.run()).next.next, w.log], ["done", ["pull", "pay 1"]]);
});

test("F: a stored job with another price, payee, URL or approval is not taken for this shop", async () => {
  const w = world();
  await w.run();
  w.goals.set(GOAL.id, { ...w.goals.get(GOAL.id), finished: null });
  const row = w.jobs.get(ID(1));
  for (const bad of [{ ...row, job: { ...row.job, units: 9999n } }, { ...row, job: { ...row.job, pay_to: pay(7) } }, { ...row, job: { ...row.job, url: url(7) } }, { ...row, terms_id: "x" }]) {
    w.jobs.set(ID(1), bad);
    assert.deepEqual(await w.step(), { ok: false, reason: "job_changed" });
  }
});

test("G: a finished goal sends nothing and gives the same answer, also when the delivery note is gone", async () => {
  const w = world();
  const first = await w.run();
  w.hints.clear();
  assert.deepEqual(await w.step(), { ...first, did: "nothing" });
  assert.deepEqual(w.log, ["pull", "pay 1"]);
});

test("the table: every pair of a pull and a payment that is not named is unknown", () => {
  const row = { candidate_id: "c1", url: url(1), pay_to: pay(1), price_units: "10000", refundable: false, job_id: ID(1) };
  const tx = `0x${"1".repeat(64)}`;
  const named = { "none/none": "in_flight pull", "sent/none": "in_flight settle", "failed/none": "not_paid null", "confirmed/none": "in_flight pay", "confirmed/rejected_before_send": "in_flight settle", "confirmed/settled": "unknown null" };
  const phases = ["none", "sent", "confirmed", "failed", "unknown"];
  for (const pull of phases) for (const p of ["none", "sent", "settled", "rejected_before_send", "unknown", "new"]) {
    const r = readAttempt(row, { pull: { phase: pull, tx }, pay: { phase: p }, returned: { phase: "none", tx: null } }, null, NOW);
    assert.equal(`${r.attempt.state} ${r.step}`, named[`${pull}/${p}`] ?? "unknown null", `${pull}/${p}`);
  }
  const back = (phase, t) => { const r = readAttempt(row, { pull: { phase: "confirmed", tx }, pay: { phase: "rejected_before_send" }, returned: { phase, tx: t } }, null, NOW); return `${r.attempt.state} ${r.step}`; };
  assert.deepEqual([back("sent", tx), back("sent", null), back("confirmed", tx), back("confirmed", null), back("failed", tx), back("unknown", null)], ["in_flight settle", "unknown null", "not_paid null", "unknown null", "in_flight settle", "unknown null"]);
  assert.equal(readAttempt(row, { pull: { phase: "sent", tx: null }, pay: { phase: "none" }, returned: { phase: "none", tx: null } }, null, NOW).attempt.state, "unknown");
});

test("the goal file store: one writer per revision, and a broken or foreign file is an error", async () => {
  const at = folder();
  const s = goalFileStore({ folder: at, termsId: termsId(TERMS) });
  const base = { v: 1, rev: 1, terms_id: termsId(TERMS), goal: GOAL, attempts: [], finished: null };
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => s.compareAndSwap(null, base))), [true, false, false]);
  assert.deepEqual(await s.read(GOAL.id), base);
  assert.equal(await s.read("another goal"), null);
  await assert.rejects(goalFileStore({ folder: at, termsId: "x" }).read(GOAL.id), /store_row_invalid/);
  await assert.rejects(s.compareAndSwap(1, { ...base, rev: 3 }), /store_row_invalid/);
  await assert.rejects(s.compareAndSwap(1, { ...base, rev: 2, attempts: [{}] }), /store_row_invalid/);
  assert.throws(() => goalFileStore({ folder: "relative", termsId: "x" }), /folder_not_absolute/);
});

test("the package does not export it", () => {
  for (const f of ["../src/index.ts", "../package.json"]) assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /goal-run|revision-files/);
});
