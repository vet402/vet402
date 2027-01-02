import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, parseAbi } from "viem";
import { termsId, validateTerms } from "../dist/one-approval/terms.js";
import { BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_USDC, PERMIT2_ADDRESS } from "../dist/one-approval/constants.js";
import { runOneStep } from "../dist/one-approval/run.js";

const OWNER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SPENDER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PAY_TO = "0xcccccccccccccccccccccccccccccccccccccccc";
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const END = NOW + 86_400_000;
const TERMS = validateTerms({ owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "30000", expires_at_ms: END, purpose: "run test" }, NOW).terms;
const JOB = { id: "job-1", units: 10_000n, pay_to: PAY_TO, url: "https://shop.example/item" };
const ABI = parseAbi(["function transferFrom(address from, address to, uint160 amount, address token)", "function transfer(address to, uint256 amount) returns (bool)"]);
const LOOP = new Set(["pull", "pay", "return_to_owner"]);

/** A store, a chain and a shop in memory. `gate(name, effect)` runs around every call, so a test can fail it or stop there. */
function world(over = {}) {
  const w = { rows: new Map(), txs: new Map(), log: [], owner: 50_000n, agent: 0n, shop: 0n, live: 30_000n, erc20: 30_000n, expires: BigInt(END / 1000), answer: "settled", receipt: "success", others: { spentUnits: 0n, inFlight: false }, gate: (_n, effect) => effect(), ...over };
  const call = (name, effect) => async (...args) => w.gate(name, () => effect(...args));
  w.store = {
    read: call("read", (id) => structuredClone(w.rows.get(id) ?? null)),
    compareAndSwap: call("cas", (rev, next) => {
      if ((w.rows.get(next.job.id)?.rev ?? null) !== rev) return false;
      w.rows.set(next.job.id, structuredClone(next));
      return true;
    }),
    others: call("others", () => w.others),
  };
  w.chain = {
    readAllowances: call("allowances", () => ({ permit2Amount: w.live, permit2ExpirationSec: w.expires, erc20AllowanceToPermit2: w.erc20, ownerBalance: w.owner })),
    send: call("send", ({ from, to, data }) => {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data });
      const tx = `0x${String(w.txs.size + 1).padStart(64, "0")}`;
      w.log.push({ functionName, from, to, args });
      const units = functionName === "transferFrom" ? args[2] : args[1];
      if (w.receipt === "success") {
        if (functionName === "transferFrom") { w.owner -= units; w.agent += units; w.live -= units; } else { w.agent -= units; w.owner += units; }
      }
      w.txs.set(tx, { receipt: w.receipt, units });
      return tx;
    }),
    receiptOf: call("receipt", (tx) => w.txs.get(tx).receipt),
    movedUnits: call("moved", (tx) => w.txs.get(tx).units),
  };
  w.seller = {
    pay: call("pay", (job) => {
      w.log.push({ functionName: "pay", job });
      if (w.answer === "settled") { w.agent -= job.units; w.shop += job.units; return { state: "settled", ref: "r1" }; }
      return w.answer === "rejected_before_send" ? { state: w.answer } : w.answer;
    }),
  };
  w.count = (name) => w.log.filter((l) => l.functionName === name).length;
  w.step = (job = JOB, nowMs = NOW, terms = TERMS) => runOneStep({ store: w.store, chain: w.chain, seller: w.seller, terms, job }, { nowMs });
  w.run = async (job, nowMs) => {
    let last;
    for (let i = 0; i < 12; i++) {
      last = await w.step(job, nowMs);
      const waiting = last.ok && last.did !== "nothing" && last.next.step === "ask_human" && (w.rows.get((job ?? JOB).id)?.pull.phase === "sent" || w.rows.get((job ?? JOB).id)?.returned.phase === "sent");
      if (!last.ok || (!LOOP.has(last.next.step) && !waiting)) break;
    }
    return last;
  };
  return w;
}
const sends = (w) => [w.count("transferFrom"), w.count("pay"), w.count("transfer")];

test("R1 pull, pay, done: one send in each step, and the exact price moves", async () => {
  const w = world();
  const did = [];
  for (let i = 0; i < 4; i++) did.push((await w.step()).did);
  assert.deepEqual(did, ["sent_pull", "recorded", "called_seller", "nothing"]);
  assert.deepEqual(sends(w), [1, 1, 0]);
  assert.deepEqual([w.owner, w.agent, w.shop], [40_000n, 0n, 10_000n]);
  assert.equal(w.log[0].to, PERMIT2_ADDRESS);
  assert.deepEqual(w.log[0].args.map((a) => String(a).toLowerCase()), [OWNER, SPENDER, "10000", BASE_SEPOLIA_USDC.toLowerCase()]);
  const last = await w.step();
  assert.equal(last.next.step, "done");
  assert.equal(last.record.pay.ref, "r1");
});

test("R2 R3 every send is stored first: a write that is refused, unclear or throws sends nothing", async () => {
  for (const [name, answer, reason] of [["false", () => false, "store_changed"], ["undefined", () => undefined, "store_unreadable"], ["1", () => 1, "store_unreadable"], ["throws", () => { throw new Error("x"); }, "store_unreadable"]]) {
    for (const until of ["transferFrom", "pay", "transfer"]) {
      const w = world({ answer: until === "transfer" ? "rejected_before_send" : "settled" });
      const before = { transferFrom: 0, pay: 2, transfer: 3 }[until];
      for (let i = 0; i < before; i++) assert.equal((await w.step()).ok, true);
      const had = sends(w);
      w.gate = (n, effect) => (n === "cas" ? answer() : effect());
      assert.deepEqual(await w.step(), { ok: false, reason }, `${name} ${until}`);
      assert.deepEqual(sends(w), had, `${name} ${until}`);
    }
  }
});

test("R4 after a pull that was sent, a new start reads the receipt and does not pull again", async () => {
  for (const [receipt, phase, step] of [["success", "confirmed", "pay"], ["reverted", "failed", "ask_human"], ["not_found", "sent", "ask_human"], ["pending", "sent", "ask_human"]]) {
    const w = world({ receipt });
    await w.step();
    for (let i = 0; i < 3 && (i === 0 || receipt !== "success"); i++) assert.equal((await w.step()).next.step, step, receipt);
    assert.equal(w.rows.get("job-1").pull.phase, phase);
    assert.deepEqual(sends(w), [1, 0, 0]);
  }
  const w = world();
  w.gate = (n, effect) => { const r = effect(); if (n === "send") throw new Error("timeout"); return r; };
  assert.equal((await w.step()).next.step, "ask_human");
  for (let i = 0; i < 3; i++) await w.step();
  assert.deepEqual(sends(w), [1, 0, 0]);
});

test("R4b an answer that is not a transaction hash is an unknown pull", async () => {
  for (const tx of ["0x1", "", null, undefined, 5, {}]) {
    const w = world();
    w.gate = (n, effect) => { const r = effect(); return n === "send" ? tx : r; };
    assert.equal((await w.step()).next.step, "ask_human");
    assert.equal(w.rows.get("job-1").pull.phase, "unknown");
    await w.step();
    assert.deepEqual(sends(w), [1, 0, 0]);
  }
});

test("R5 an unclear answer of the shop is never paid again and never returned", async () => {
  const bad = [undefined, null, {}, { state: "unknown" }, { state: "settled" }, { state: "settled", ref: "" }, { state: "settled", ref: 1 }, { state: "REJECTED_BEFORE_SEND" }, "rejected", 5, { get state() { throw new Error("x"); } }];
  for (const answer of bad) {
    const w = world({ answer });
    await w.run();
    for (let i = 0; i < 3; i++) assert.equal((await w.step()).next.step, "ask_human");
    assert.deepEqual(sends(w), [1, 1, 0]);
  }
  const w = world();
  w.gate = (n, effect) => { const r = effect(); if (n === "pay") throw new Error("timeout"); return r; };
  assert.equal((await w.run()).next.step, "ask_human");
  assert.deepEqual(sends(w), [1, 1, 0]);
});

test("R6 R7 a payment refused before it was sent goes back to the owner once, and a reverted return can be sent again", async () => {
  const w = world({ answer: "rejected_before_send" });
  const last = await w.run();
  assert.equal(last.next.step, "done");
  assert.equal(last.record.pay.phase, "rejected_before_send");
  assert.deepEqual([w.owner, w.agent, w.shop], [50_000n, 0n, 0n]);
  assert.deepEqual(w.log.at(-1).args.map((a) => String(a).toLowerCase()), [OWNER, "10000"]);
  for (let i = 0; i < 3; i++) await w.step();
  assert.deepEqual(sends(w), [1, 1, 1]);

  const r = world({ answer: "rejected_before_send" });
  for (let i = 0; i < 3; i++) await r.step();
  r.receipt = "reverted";
  await r.step();
  assert.equal((await r.step()).next.step, "return_to_owner");
  r.receipt = "success";
  assert.equal((await r.run()).next.step, "done");
  assert.deepEqual([r.owner, r.agent], [50_000n, 0n]);
});

test("R8 many runners on one job: one pull, one payment, one return", async () => {
  for (const answer of ["settled", "rejected_before_send"]) {
    const w = world({ answer });
    w.gate = async (_n, effect) => { await new Promise((r) => setImmediate(r)); const out = effect(); await new Promise((r) => setImmediate(r)); return out; };
    for (let round = 0; round < 10; round++) await Promise.all(Array.from({ length: 5 }, () => w.step()));
    assert.deepEqual(sends(w), [1, 1, answer === "settled" ? 0 : 1]);
    assert.equal((await w.step()).next.step, "done");
  }
});

test("R9 another price, recipient or address under the same id stops", async () => {
  for (const change of [{ units: 9_999n }, { pay_to: OWNER }, { url: "https://shop.example/other" }]) {
    const w = world();
    await w.step();
    await w.step();
    assert.deepEqual(await w.step({ ...JOB, ...change }), { ok: false, reason: "job_changed" });
    assert.deepEqual(sends(w), [1, 0, 0]);
  }
  const moving = { ...JOB, n: 0, get units() { return this.n++ === 0 ? 10_000n : 30_000n; } };
  const w = world();
  await w.step(moving);
  assert.equal(w.log[0].args[2], 10_000n);
});

test("R10 nothing is pulled over the cap, after the end, after a revocation, beside another open job or on a failed read", async () => {
  const cases = [
    [{ others: { spentUnits: 20_001n, inFlight: false } }, "over_terms_budget"], [{ others: { spentUnits: "unknown", inFlight: false } }, "unknown_spent"],
    [{ others: { spentUnits: 0n, inFlight: true } }, "payment_in_flight"], [{ others: { spentUnits: 0n } }, "payment_in_flight"],
    [{ live: 0n }, "permit2_not_live"], [{ live: 9_999n }, "permit2_amount_insufficient"], [{ expires: BigInt(NOW / 1000) - 1n }, "permit2_not_live"], [{ live: "unknown" }, "unknown_onchain_reads"],
    [{ erc20: 0n }, "erc20_allowance_insufficient"], [{ owner: 9_999n }, "owner_balance_insufficient"],
  ];
  for (const [over, reason] of cases) {
    const w = world(over);
    assert.deepEqual(await w.step(), { ok: false, reason });
    assert.deepEqual([sends(w), w.rows.size], [[0, 0, 0], 0], reason);
  }
  assert.equal((await world().step(JOB, END)).ok, false);
  for (const [name, reason] of [["read", "store_unreadable"], ["others", "store_unreadable"], ["allowances", "unknown_onchain_reads"]]) {
    const w = world({ gate: (n, effect) => { if (n === name) throw new Error("x"); return effect(); } });
    assert.deepEqual(await w.step(), { ok: false, reason });
    assert.deepEqual(sends(w), [0, 0, 0]);
  }
});

test("R11 a receipt that moved another amount is not paid on, and one that cannot be read is read again", async () => {
  const w = world();
  await w.step();
  const tx = w.txs.get(w.rows.get("job-1").pull.tx);
  tx.units = "unknown";
  assert.deepEqual(await w.step(), { ok: false, reason: "receipt_unreadable" });
  tx.units = 9_999n;
  assert.equal((await w.step()).next.step, "ask_human");
  assert.equal((await w.step()).next.step, "ask_human");
  assert.deepEqual(sends(w), [1, 0, 0]);
});

test("R12 when the terms end after the pull, no payment starts and nothing is returned by itself", async () => {
  const w = world();
  await w.step();
  await w.step();
  assert.equal((await w.step(JOB, END)).next.step, "ask_human");
  assert.deepEqual(sends(w), [1, 0, 0]);
});

test("R13 records and inputs that cannot be read end with a reason", async () => {
  const good = { v: 1, rev: 3, terms_id: termsId(TERMS), job: JOB, pull: { phase: "confirmed", tx: `0x${"1".repeat(64)}`, units: 10_000n }, pay: { phase: "none", ref: null }, returned: { phase: "none", tx: null } };
  const t = `0x${"2".repeat(64)}`;
  for (const bad of [{ v: 2 }, { terms_id: undefined }, { pull: { ...good.pull, units: 9_999n } }, { pull: { ...good.pull, units: 10_001n } }, { rev: -1 }, { rev: 1.5 }, { pull: { phase: "confirmed", tx: null, units: 1n } }, { pull: { ...good.pull, units: null } }, { pull: { ...good.pull, phase: "CONFIRMED" } }, { pull: { phase: "none", tx: t, units: null } }, { pay: { phase: "paid", ref: null } }, { pull: { phase: "none", tx: null, units: null }, pay: { phase: "settled", ref: "x" } }, { returned: { phase: "confirmed", tx: t } }, { returned: null }, { job: null }]) {
    const w = world();
    w.rows.set("job-1", { ...good, ...bad });
    const r = await w.step();
    assert.equal(r.ok, false, JSON.stringify(Object.keys(bad)));
    assert.ok(["record_invalid", "unreadable_input"].includes(r.reason), r.reason);
    assert.deepEqual(sends(w), [0, 0, 0]);
  }
  for (const bad of [{ id: "" }, { id: 1 }, { units: 0n }, { units: -1n }, { units: 1 }, { pay_to: "0x1" }, { url: "" }]) assert.deepEqual(await world().step({ ...JOB, ...bad }), { ok: false, reason: "job_invalid" });
  for (const bad of [null, undefined, { get id() { throw new Error("x"); } }]) assert.equal((await world().step(bad === undefined ? null : bad)).reason, "unreadable_input");
  for (const nowMs of [NaN, -1, 1.5, "1"]) assert.deepEqual(await world().step(JOB, nowMs), { ok: false, reason: "invalid_now" });
});

test("R17 other terms under the same id stop before anything is read or sent", async () => {
  const other = { owner: PAY_TO, spender: PAY_TO, token: PAY_TO, chain_id: 8453, total_units: "30001", expires_at_ms: END + 1, purpose: "x" };
  for (const before of [1, 2, 3, 4]) {
    for (const [key, value] of Object.entries(other)) {
      const w = world({ answer: "rejected_before_send" });
      for (let i = 0; i < before; i++) await w.step();
      const had = sends(w), row = structuredClone(w.rows.get("job-1"));
      const r = await w.step(JOB, NOW, { ...TERMS, [key]: value });
      assert.deepEqual(r, { ok: false, reason: "terms_changed" }, `${before} ${key}`);
      assert.deepEqual([sends(w), w.rows.get("job-1")], [had, row]);
      assert.equal((await w.run()).next.step, "done");
      assert.deepEqual([w.owner, w.agent, sends(w)], [50_000n, 0n, [1, 1, 1]]);
    }
  }
  assert.equal(termsId(TERMS), termsId({ ...TERMS, owner: OWNER.replace(/a/g, "A").replace("0X", "0x"), token: TERMS.token.toLowerCase() }));
});

test("R18 terms that change while a call is out do not change where the money goes", async () => {
  const w = world({ answer: "rejected_before_send" });
  for (let i = 0; i < 3; i++) await w.step();
  const terms = { ...TERMS };
  w.gate = (n, effect) => { if (n === "cas") terms.owner = PAY_TO; return effect(); };
  await w.step(JOB, NOW, terms);
  assert.equal(String(w.log.at(-1).args[0]).toLowerCase(), OWNER);
});

test("R14 nothing in the package exports it", () => {
  assert.doesNotMatch(readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"), /one-approval/);
  assert.doesNotMatch(JSON.stringify(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).exports), /one-approval/);
});

test("R15 dying before or after any call, then starting again: at most one pull, one payment and one return, and no money is lost", async () => {
  for (const answer of ["settled", "rejected_before_send"]) {
    let points = 0;
    for (let at = 0; ; at++) {
      let reached = false;
      for (const after of [false, true]) {
        const w = world({ answer });
        let n = 0, dead;
        const died = new Promise((r) => { dead = r; });
        w.gate = (_name, effect) => {
          if (n++ !== at) return effect();
          reached = true;
          if (after) effect();
          dead("died");
          return new Promise(() => {});
        };
        const first = await Promise.race([w.run(), died]);
        if (first !== "died") break;
        points++;
        w.gate = (_name, effect) => effect();
        const last = await w.run();
        for (let i = 0; i < 3; i++) await w.step();
        const s = sends(w);
        assert.ok(s.every((c) => c <= 1), `${answer} ${at} ${after}: ${s}`);
        assert.equal(w.owner + w.agent + w.shop, 50_000n);
        assert.ok(s[1] === 0 || w.rows.get("job-1").pay.phase !== "none", "a call to the shop is always on record");
        assert.ok(last.ok && ["done", "ask_human"].includes(last.next.step), `${answer} ${at} ${after}: ${JSON.stringify(last, (_k, v) => String(v) === "[object Object]" ? v : String(v))}`);
      }
      if (!reached) break;
    }
    assert.ok(points > 20, `${points}`);
  }
});

test("R16 a transaction that went out but could not be stored is named in the answer", async () => {
  const w = world();
  let cas = 0;
  w.gate = (n, effect) => (n === "cas" && ++cas === 2 ? false : effect());
  const r = await w.step();
  assert.deepEqual([r.ok, r.reason, r.tx], [false, "store_changed", [...w.txs.keys()][0]]);
  assert.equal((await w.step()).next.step, "ask_human");
  assert.deepEqual(sends(w), [1, 0, 0]);
});
