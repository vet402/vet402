import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isLedgerCountable, nestedLedgerApply, remainingUnder } from "../dist/hire-by-name/nested-ledger.js";
import { applyOp } from "../dist/hire-by-name/store.js";

const here = dirname(fileURLToPath(import.meta.url));
const PKG_JSON = join(here, "../package.json");
const SDK_INDEX = join(here, "../dist/index.js");

const EXPIRES = Date.parse("2027-02-01T00:00:00.000Z");
const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const FACTS_ACTIVE = { now_ms: NOW, revocation: "active" };

function root(over = {}) {
  return {
    mandate_id: "mandate-test-1",
    cap_atomic: "1000000",
    expires_at_ms: EXPIRES,
    ...over,
  };
}

function ledger(cap = "1000000", over = {}) {
  return { v: 1, rev: over.rev ?? 0, root: root({ cap_atomic: cap, ...over.root }), holds: {} };
}

function apply(ledgerState, op, facts = FACTS_ACTIVE) {
  const before = JSON.stringify(ledgerState);
  const r = nestedLedgerApply(ledgerState, op, facts);
  assert.equal(JSON.stringify(ledgerState), before, "the input never changes");
  return r;
}

function mustOk(ledgerState, op, facts = FACTS_ACTIVE) {
  const r = apply(ledgerState, op, facts);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.ledger;
}

// T1 counterexample 1: inner 50 allowed (parent 100, child 50).
test("T1 inner 50 under parent 100 is allowed", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "inner", amount_atomic: "50" });
  assert.equal(l.holds.inner.amount_atomic, "50");
  assert.equal(l.holds.inner.state, "reserved");
  assert.equal(remainingUnder(l, "root"), 50n);
});

// T2 counterexample 2: outer 150 exceeds root cap before signing.
test("T2 outer 150 on root cap 100 yields parent_budget_exceeded", () => {
  const l = ledger("100");
  const r = apply(l, { kind: "open", parent: "root", hold_id: "outer", amount_atomic: "150" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "parent_budget_exceeded");
});

// T3 counterexample 3: 61 inside 60 yields child_budget_exceeded.
test("T3 open 61 inside hold 60 yields child_budget_exceeded", () => {
  let l = ledger("1000");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "p60", amount_atomic: "60" });
  const r = apply(l, { kind: "open", parent: "p60", hold_id: "c61", amount_atomic: "61" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "child_budget_exceeded");
});

// T4 counterexample 4: exact remaining amount allowed.
test("T4 open exact remaining amount is allowed", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "40" });
  const r = apply(l, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "60" });
  assert.equal(r.ok, true);
});

// T5 counterexample 5: one unit over remaining rejected.
test("T5 one atomic over remaining is rejected", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "40" });
  const r = apply(l, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "61" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "parent_budget_exceeded");
});

// T6 counterexample 6: concurrent open 60 twice on cap 100 (one succeeds).
test("T6 concurrent two opens of 60 on cap 100 only one succeeds", async () => {
  const initial = ledger("100");
  let state = structuredClone(initial);
  const store = {
    async read() {
      return structuredClone(state);
    },
    async compareAndSwap(expected_rev, next) {
      if (state.rev !== expected_rev) return false;
      state = next;
      return true;
    },
  };
  const op = { kind: "open", parent: "root", hold_id: "race", amount_atomic: "60" };
  const [a, b] = await Promise.all([
    applyOp(store, { ...op, hold_id: "race-a" }, FACTS_ACTIVE),
    applyOp(store, { ...op, hold_id: "race-b" }, FACTS_ACTIVE),
  ]);
  const wins = [a, b].filter((x) => x.ok);
  assert.equal(wins.length, 1);
  assert.equal([a, b].filter((x) => !x.ok && x.reason === "parent_budget_exceeded").length, 1);
});

// T7 counterexample 7: release reserved before signing frees budget.
test("T7 release_unstarted on reserved releases budget", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "50" });
  assert.equal(remainingUnder(l, "root"), 50n);
  l = mustOk(l, { kind: "release_unstarted", hold_id: "a" });
  assert.equal(l.holds.a.state, "released");
  assert.equal(remainingUnder(l, "root"), 100n);
});

// T8 counterexample 8: after signing started, release blocked (no double free).
test("T8 release after mark_signing is hold_state_invalid", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "50" });
  l = mustOk(l, { kind: "mark_signing", hold_id: "a" });
  const r = apply(l, { kind: "release_unstarted", hold_id: "a" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "hold_state_invalid");
  assert.equal(remainingUnder(l, "root"), 50n);
});

// T9 counterexample 9: clock rewind does not grow remaining.
test("T9 a clock more than five seconds before the newest hold yields clock_invalid", () => {
  let l = ledger("100");
  const t0 = NOW;
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "10" }, { now_ms: t0, revocation: "active" });
  const r = apply(
    l,
    { kind: "mark_signing", hold_id: "a" },
    { now_ms: t0 - 5_001, revocation: "active" },
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "clock_invalid");
});

test("T9b a clock up to five seconds behind the newest hold opens and signs at the time of that hold", () => {
  const held = mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "a", amount_atomic: "10" }, { now_ms: NOW, revocation: "active" });
  for (const behind of [1, 5_000]) {
    const facts = { now_ms: NOW - behind, revocation: "active" };
    const l = mustOk(held, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "90" }, facts);
    assert.equal(l.holds.b.created_at_ms, NOW);
    mustOk(l, { kind: "mark_signing", hold_id: "b" }, facts);
    assert.equal(apply(held, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "91" }, facts).reason, "parent_budget_exceeded");
  }
});

test("T9c the five seconds count from the caller's clock, whatever holds lie between", () => {
  const hold = (ms) => ({ parent: "root", amount_atomic: "1", state: "reserved", created_at_ms: NOW + ms });
  for (const ahead of [[5_001], [4_000, 8_000], [8_000, 4_000]]) {
    const l = { ...ledger("100"), holds: Object.fromEntries(ahead.map((ms, i) => [`h${i}`, hold(ms)])) };
    for (const op of [{ kind: "open", parent: "root", hold_id: "b", amount_atomic: "1" }, { kind: "mark_signing", hold_id: "h0" }]) {
      assert.equal(apply(l, op, { now_ms: NOW, revocation: "active" }).reason, "clock_invalid");
    }
  }
});

test("T9d a clock behind the newest hold does not keep an ended mandate open", () => {
  const l = { ...ledger("100"), holds: { peer: { parent: "root", amount_atomic: "1", state: "reserved", created_at_ms: EXPIRES } } };
  for (const op of [{ kind: "open", parent: "root", hold_id: "b", amount_atomic: "1" }, { kind: "mark_signing", hold_id: "peer" }]) {
    assert.equal(apply(l, op, { now_ms: EXPIRES - 1, revocation: "active" }).reason, "mandate_expired");
    assert.equal(apply(l, op, { now_ms: EXPIRES, revocation: "active" }).reason, "mandate_expired");
  }
});

// T10 counterexample 10: after mandate expired, open rejected and remaining unchanged.
test("T10 mandate expired rejects open without growing remaining", () => {
  const l = ledger("100");
  const r = apply(l, { kind: "open", parent: "root", hold_id: "x", amount_atomic: "10" }, {
    now_ms: EXPIRES + 1,
    revocation: "active",
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "mandate_expired");
  assert.equal(remainingUnder(l, "root"), 100n);
});

// T11 counterexample 11: uncountable ledger blocks signing.
test("T11 budget_uncountable blocks mark_signing via applyOp", async () => {
  const bad = ledger("100");
  bad.holds.broken = {
    parent: "root",
    amount_atomic: "1.5",
    state: "reserved",
    created_at_ms: NOW,
  };
  assert.equal(isLedgerCountable(bad), false);
  const store = {
    async read() {
      return structuredClone(bad);
    },
    async compareAndSwap() {
      return true;
    },
  };
  const r = await applyOp(store, { kind: "mark_signing", hold_id: "broken" }, FACTS_ACTIVE);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "budget_uncountable");
});

// T12 counterexample 12: revocation unavailable blocks signing.
test("T12 revocation_check_unavailable blocks mark_signing", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "10" });
  const r = apply(l, { kind: "mark_signing", hold_id: "a" }, { now_ms: NOW, revocation: "unavailable" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "revocation_check_unavailable");
});

// T13 counterexample 13: zero and negative amounts rejected.
test("T13 zero amount yields amount_invalid", () => {
  const l = ledger("100");
  const r = apply(l, { kind: "open", parent: "root", hold_id: "z", amount_atomic: "0" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "amount_invalid");
});

// T14 scene C: parent_budget_exceeded with remaining 400000 and request 500000.
test("T14 scene C parent_budget_exceeded remaining 400000 request 500000", () => {
  let l = ledger("1000000");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "used", amount_atomic: "600000" });
  assert.equal(remainingUnder(l, "root"), 400000n);
  const r = apply(l, { kind: "open", parent: "root", hold_id: "grand", amount_atomic: "500000" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "parent_budget_exceeded");
  assert.equal(r.parent_remaining_atomic, "400000");
  assert.equal(r.requested_atomic, "500000");
});

// T15 every step on every state. null means allowed.
test("T15 only the listed moves pass", () => {
  const to = {
    reserved: [], released: ["release_unstarted"], signing: ["mark_signing"],
    committed: ["mark_signing", "commit"], unknown: ["mark_signing", "settle_unknown"],
  };
  const allowed = new Set(["reserved release_unstarted", "reserved mark_signing", "signing commit", "signing settle_unknown"]);
  for (const [state, path] of Object.entries(to)) {
    for (const kind of ["release_unstarted", "mark_signing", "commit", "settle_unknown"]) {
      let l = mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "h", amount_atomic: "10" });
      for (const step of path) l = mustOk(l, { kind: step, hold_id: "h" });
      assert.equal(l.holds.h.state, state);
      const r = apply(l, { kind, hold_id: "h" });
      assert.equal(r.ok ? null : r.reason, allowed.has(`${state} ${kind}`) ? null : "hold_state_invalid", `${state} ${kind}`);
    }
    const child = apply(
      to[state].reduce((l, step) => mustOk(l, { kind: step, hold_id: "h" }), mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "h", amount_atomic: "10" })),
      { kind: "open", parent: "h", hold_id: "c", amount_atomic: "1" },
    );
    assert.equal(child.ok ? null : child.reason, state === "reserved" ? null : "hold_state_invalid", state);
  }
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// Counted here on its own, without the code under test.
function spentUnder(l, parent) {
  return Object.values(l.holds).reduce((n, h) => (h.parent === parent && h.state !== "released" ? n + BigInt(h.amount_atomic) : n), 0n);
}

test("T16 2000 random steps keep every parent over its children, and paid amounts stay", () => {
  const rng = mulberry32(0xdecafbad);
  let l = ledger("200000");
  const final = new Map();
  const seen = { open: 0, refused: 0, final: 0 };
  for (let i = 0; i < 2000; i += 1) {
    const ids = Object.keys(l.holds);
    const kind = pick(rng, ["open", "release_unstarted", "mark_signing", "commit", "settle_unknown"]);
    const op = kind === "open"
      ? { kind, parent: rng() < 0.3 ? "root" : pick(rng, ["root", ...ids]), hold_id: `h${i}`, amount_atomic: String(Math.floor(rng() * 1500)) }
      : { kind, hold_id: pick(rng, [...ids, "none"]) };
    const r = apply(l, op);
    if (!r.ok) { seen.refused += 1; continue; }
    assert.equal(r.ledger.rev, l.rev + 1);
    l = r.ledger;
    if (kind === "open") seen.open += 1;
    if (kind === "commit" || kind === "settle_unknown") final.set(op.hold_id, JSON.stringify(l.holds[op.hold_id]));
    assert.ok(spentUnder(l, "root") <= 200000n);
    for (const [id, h] of Object.entries(l.holds)) assert.ok(spentUnder(l, id) <= BigInt(h.amount_atomic), id);
    for (const [id, was] of final) assert.equal(JSON.stringify(l.holds[id]), was);
  }
  seen.final = final.size;
  assert.ok(seen.open > 50 && seen.refused > 50 && seen.final > 10, JSON.stringify(seen));
});

test("T17 losing CAS retries end with ledger_busy", async () => {
  let state = ledger("100");
  let casWins = 0;
  const store = {
    async read() {
      return structuredClone(state);
    },
    async compareAndSwap(expected_rev, next) {
      casWins += 1;
      if (casWins < 6) return false;
      state = next;
      return true;
    },
  };
  const r = await applyOp(
    store,
    { kind: "open", parent: "root", hold_id: "busy", amount_atomic: "1" },
    FACTS_ACTIVE,
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, "ledger_busy");
});

const BROKEN_CASES = [
  ["negative cap", (l) => { l.root.cap_atomic = "-1"; }],
  ["decimal amount", (l) => { l.holds.a = { parent: "root", amount_atomic: "1.5", state: "reserved", created_at_ms: NOW }; }],
  ["exponent amount", (l) => { l.root.cap_atomic = "1e2"; }],
  ["leading zero 01", (l) => { l.holds.a = { parent: "root", amount_atomic: "01", state: "reserved", created_at_ms: NOW }; }],
  ...[NaN, undefined, null, Infinity, -1, 1.5, "1"].map((ms) => [`a hold made at ${ms}`, (l) => { l.holds.a = { parent: "root", amount_atomic: "1", state: "reserved", created_at_ms: ms }; }]),
  ["unknown state", (l) => { l.holds.a = { parent: "root", amount_atomic: "1", state: "gone", created_at_ms: NOW }; }],
  ["orphan parent", (l) => { l.holds.a = { parent: "missing", amount_atomic: "1", state: "reserved", created_at_ms: NOW }; }],
  ["a hold of zero", (l) => { l.holds.a = { parent: "root", amount_atomic: "0", state: "reserved", created_at_ms: NOW }; }],
  ["time that is not a number", (l) => { l.root.expires_at_ms = NaN; }],
  ["a hold that was split and then paid", (l) => {
    l.holds.a = { parent: "root", amount_atomic: "9", state: "signing", created_at_ms: NOW };
    l.holds.b = { parent: "a", amount_atomic: "1", state: "reserved", created_at_ms: NOW };
  }],
  ["a returned hold with a running child", (l) => {
    l.holds.a = { parent: "root", amount_atomic: "9", state: "released", created_at_ms: NOW };
    l.holds.b = { parent: "a", amount_atomic: "1", state: "signing", created_at_ms: NOW };
  }],
  ["a chain of four", (l) => {
    for (const [id, parent] of [["a", "root"], ["b", "a"], ["c", "b"], ["d", "c"]]) l.holds[id] = { parent, amount_atomic: "1", state: "reserved", created_at_ms: NOW };
  }],
  ["parent cycle", (l) => {
    l.holds.a = { parent: "b", amount_atomic: "1", state: "reserved", created_at_ms: NOW };
    l.holds.b = { parent: "a", amount_atomic: "1", state: "reserved", created_at_ms: NOW };
  }],
  ["sum exceeds cap", (l) => {
    l.holds.a = { parent: "root", amount_atomic: "60", state: "reserved", created_at_ms: NOW };
    l.holds.b = { parent: "root", amount_atomic: "50", state: "reserved", created_at_ms: NOW };
  }],
];

for (const [name, mutate] of BROKEN_CASES) {
  test(`T18 ${name} is budget_uncountable`, () => {
    let l = ledger("100");
    if (name === "decimal amount" || name === "leading zero 01" || name === "unknown state" || name === "orphan parent") {
      l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "10" });
    }
    if (name === "parent cycle" || name === "sum exceeds cap") {
      l = ledger("100");
    }
    mutate(l);
    assert.equal(isLedgerCountable(l), false);
    for (const op of [{ kind: "open", parent: "root", hold_id: "new", amount_atomic: "1" }, { kind: "mark_signing", hold_id: "a" }, { kind: "commit", hold_id: "a" }]) {
      assert.deepEqual(nestedLedgerApply(l, op, FACTS_ACTIVE), { ok: false, reason: "budget_uncountable" });
    }
  });
}

test("T19 hire-by-name is not in package exports or index", () => {
  const pkg = JSON.parse(readFileSync(PKG_JSON, "utf8"));
  const text = JSON.stringify(pkg.exports);
  assert.equal(text.includes("hire-by-name"), false);
  const indexSrc = readFileSync(SDK_INDEX, "utf8");
  assert.equal(indexSrc.includes("hire-by-name"), false);
});

test("mark_signing rejects hold with children", () => {
  let l = ledger("1000");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "parent", amount_atomic: "100" });
  l = mustOk(l, { kind: "open", parent: "parent", hold_id: "child", amount_atomic: "10" });
  const r = apply(l, { kind: "mark_signing", hold_id: "parent" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "hold_has_children");
});

test("release_unstarted rejects when child not released", () => {
  let l = ledger("1000");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "parent", amount_atomic: "100" });
  l = mustOk(l, { kind: "open", parent: "parent", hold_id: "child", amount_atomic: "10" });
  const r = apply(l, { kind: "release_unstarted", hold_id: "parent" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "hold_has_children");
});

test("successful ops bump rev by one", () => {
  let l = ledger("100");
  assert.equal(l.rev, 0);
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "1" });
  assert.equal(l.rev, 1);
});

test("mandate_revoked blocks open", () => {
  const l = ledger("100");
  const r = apply(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "1" }, {
    now_ms: NOW,
    revocation: "revoked",
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "mandate_revoked");
});

test("commit and settle_unknown pass after expiry", () => {
  let l = ledger("100");
  l = mustOk(l, { kind: "open", parent: "root", hold_id: "a", amount_atomic: "5" });
  l = mustOk(l, { kind: "mark_signing", hold_id: "a" });
  const expiredFacts = { now_ms: EXPIRES + 10_000, revocation: "active" };
  l = mustOk(l, { kind: "commit", hold_id: "a" }, expiredFacts);
  assert.equal(l.holds.a.state, "committed");
});

test("a clock that cannot be read or went back, and a revocation answer that is not active, stop new money only", () => {
  const held = mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "a", amount_atomic: "5" });
  const cases = [
    [{ now_ms: NaN }, "clock_invalid"], [{ now_ms: undefined }, "clock_invalid"], [{ now_ms: Infinity }, "clock_invalid"],
    [{ now_ms: NOW - 5_001 }, "clock_invalid"], [{ now_ms: EXPIRES }, "mandate_expired"],
    [{ revocation: undefined }, "revocation_check_unavailable"], [{ revocation: "yes" }, "revocation_check_unavailable"],
  ];
  const signing = mustOk(held, { kind: "mark_signing", hold_id: "a" });
  for (const [over, reason] of cases) {
    const facts = { ...FACTS_ACTIVE, ...over };
    assert.equal(apply(held, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "1" }, facts).reason, reason);
    assert.equal(apply(held, { kind: "mark_signing", hold_id: "a" }, facts).reason, reason);
    for (const kind of ["commit", "settle_unknown"]) mustOk(signing, { kind, hold_id: "a" }, facts);
    mustOk(held, { kind: "release_unstarted", hold_id: "a" }, facts);
  }
  mustOk(held, { kind: "mark_signing", hold_id: "a" }, { ...FACTS_ACTIVE, now_ms: EXPIRES - 1 });
});

test("ids, depth and the number of holds are limited, each with its own reason", () => {
  let l = ledger("100000");
  for (const hold_id of ["root", "constructor", "__proto__", "", "A", "a b", "a".repeat(65), 1, null]) {
    assert.equal(apply(l, { kind: "open", parent: "root", hold_id, amount_atomic: "1" }).reason, "hold_id_invalid", String(hold_id));
  }
  for (const amount_atomic of ["-1", "1.0", "1e3", "01", " 1", "", 5, "9".repeat(79)]) {
    assert.equal(apply(l, { kind: "open", parent: "root", hold_id: "x", amount_atomic }).reason, "amount_invalid", String(amount_atomic));
  }
  for (const [hold_id, parent] of [["a", "root"], ["b", "a"], ["c", "b"]]) l = mustOk(l, { kind: "open", parent, hold_id, amount_atomic: "10" });
  assert.equal(apply(l, { kind: "open", parent: "c", hold_id: "d", amount_atomic: "1" }).reason, "too_deep");
  assert.equal(apply(l, { kind: "open", parent: "toString", hold_id: "d", amount_atomic: "1" }).reason, "hold_unknown");
  for (let i = Object.keys(l.holds).length; i < 1000; i += 1) l.holds[`n${i}`] = { parent: "root", amount_atomic: "1", state: "reserved", created_at_ms: NOW };
  assert.equal(apply(l, { kind: "open", parent: "root", hold_id: "d", amount_atomic: "1" }).reason, "too_many_holds");
});

test("a store that fails or does not say yes never gives ok", async () => {
  const held = mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "a", amount_atomic: "5" });
  const run = (over) => applyOp({ read: async () => held, compareAndSwap: async () => true, ...over }, { kind: "mark_signing", hold_id: "a" }, FACTS_ACTIVE);
  assert.equal((await run({})).ok, true);
  const broken = async () => { throw new Error("EIO"); };
  for (const [over, reason] of [[{ read: broken }, "budget_uncountable"], [{ read: async () => null }, "budget_uncountable"], [{ compareAndSwap: broken }, "budget_uncountable"], [{ compareAndSwap: async () => undefined }, "ledger_busy"]]) {
    assert.deepEqual(await run(over), { ok: false, reason });
  }
});

test("a hold id is used once, so a paid hold is never written over", () => {
  let l = mustOk(ledger("100"), { kind: "open", parent: "root", hold_id: "a", amount_atomic: "90" });
  const again = { kind: "open", parent: "root", hold_id: "a", amount_atomic: "1" };
  assert.equal(apply(l, again).reason, "hold_exists");
  for (const kind of ["mark_signing", "commit"]) {
    l = mustOk(l, { kind, hold_id: "a" });
    assert.equal(apply(l, again).reason, "hold_exists");
  }
  assert.equal(remainingUnder(l, "root"), 10n);
});

test("an unreadable move or fact is refused, and nothing throws", () => {
  const fresh = ledger();
  for (const op of [null, undefined, 1, {}, { kind: "nope", hold_id: "a" }, { kind: "toString", hold_id: "a" }, { kind: "__proto__", hold_id: "a" }]) {
    assert.equal(nestedLedgerApply(fresh, op, FACTS_ACTIVE).ok, false);
    assert.equal(nestedLedgerApply(fresh, op, FACTS_ACTIVE).reason, "budget_uncountable");
  }
  for (const facts of [null, undefined, 1]) {
    assert.equal(nestedLedgerApply(fresh, { kind: "open", hold_id: "a", parent: "root", amount_atomic: "1" }, facts).reason, "clock_invalid");
  }
});

test("the returned ledger shares nothing with the one that was passed in", () => {
  const first = mustOk(ledger(), { kind: "open", parent: "root", hold_id: "a", amount_atomic: "1" });
  const second = mustOk(first, { kind: "open", parent: "root", hold_id: "b", amount_atomic: "1" });
  assert.notEqual(second.root, first.root);
  assert.notEqual(second.holds.a, first.holds.a);
  assert.deepEqual(second.holds.a, first.holds.a);
});

test("a step, a clock or a ledger that cannot be read stops with a reason, and each field is read once", () => {
  const bad = (key, rest) => Object.defineProperty({ ...rest }, key, { enumerable: true, get() { throw new Error("x"); } });
  const open = { kind: "open", hold_id: "a", parent: "root", amount_atomic: "1" };
  for (const key of Object.keys(open)) assert.equal(nestedLedgerApply(ledger(), bad(key, open), FACTS_ACTIVE).reason, "budget_uncountable", key);
  for (const key of ["now_ms", "revocation"]) assert.equal(nestedLedgerApply(ledger(), open, bad(key, FACTS_ACTIVE)).reason, "clock_invalid", key);
  assert.equal(nestedLedgerApply(bad("holds", ledger()), open, FACTS_ACTIVE).reason, "budget_uncountable");
  let reads = 0;
  const shifty = Object.defineProperty({ ...open }, "amount_atomic", { enumerable: true, get: () => (reads++ === 0 ? "1" : "999") });
  assert.equal(nestedLedgerApply(ledger(), shifty, FACTS_ACTIVE).ledger.holds.a.amount_atomic, "1");
  assert.equal(reads, 1);
});
