import assert from "node:assert/strict";
import test from "node:test";
import { planNext } from "../dist/until-delivered/plan.js";

const NET = "eip155:8453";
const TOK = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const NOW = 1_800_000_000_000;
const DEAD = NOW + 3_600_000;
const pay = (n) => `0x${String(n).repeat(40)}`;
const url = (n) => `https://shop-${n}.example/x`;
const tx = (n) => `0x${String(n).padStart(64, "a")}`;

const goal = (o = {}) => ({ id: "g", network: NET, token: TOK, total_units: "10000", max_per_call_units: "5000", max_attempts: 3, deadline_ms: DEAD, ...o });
const cand = (n, o = {}) => ({ id: `c${n}`, pay_to: pay(n), url: url(n), network: NET, token: TOK, price_units: "3000", refundable: true, verdict: "ALLOW", ...o });
const refund = (state, o = {}) => ({ state, units: state === "final" ? "3000" : "0", tx: state === "final" ? tx(1) : "", by_ms: NOW + 1000, ...o });
const row = (n, state, r = null, o = {}) => ({ candidate_id: `c${n}`, url: url(n), pay_to: pay(n), paid_units: state === "not_paid" ? "0" : "3000", state, refund: r, ...o });
const next = (attempts, candidates = [cand(8)], g = {}, nowMs = NOW) => planNext({ goal: goal(g), attempts, candidates }, { nowMs });
const is = (got, want) => {
  for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${k} in ${JSON.stringify(got)}`);
};

test("1: a delivered answer ends the job, whatever else is open", () => {
  is(next([row(1, "unknown"), row(2, "delivered")]), { next: "done", candidate_id: "c2", spent_units: "6000", remaining_units: "4000" });
});

test("2: nothing is bought while a payment is open or not known", () => {
  is(next([row(1, "in_flight")]), { next: "wait", until_ms: DEAD, why: "in_flight" });
  is(next([row(1, "in_flight")], undefined, {}, DEAD - 1), { next: "wait" });
  is(next([row(1, "in_flight")], undefined, {}, DEAD), { next: "ask_human", reason: "attempt_late" });
  is(next([row(1, "unknown")]), { next: "ask_human", reason: "attempt_unknown" });
  is(next([row(1, "in_flight"), row(2, "unknown")]), { next: "ask_human", reason: "attempt_unknown" });
});

test("3: a promised or sent refund is waited for until its time, then a person is asked", () => {
  for (const s of ["promised", "sent"]) {
    is(next([row(1, "not_delivered", refund(s))], undefined, {}, NOW + 999), { next: "wait", until_ms: NOW + 1000, why: "refund_pending" });
    is(next([row(1, "not_delivered", refund(s))], undefined, {}, NOW + 1000), { next: "ask_human", reason: "refund_late" });
  }
  is(next([row(1, "not_delivered", refund("unknown"))]), { next: "ask_human", reason: "refund_unknown" });
  is(next([row(1, "not_delivered", null)]), { next: "ask_human", reason: "refund_unknown" });
  is(next([row(1, "not_delivered", refund("sent", { by_ms: NOW + 50 })), row(2, "not_delivered", refund("promised"))]), { next: "wait", until_ms: NOW + 50 });
  is(next([row(1, "not_delivered", refund("sent")), row(2, "not_delivered", refund("unknown"))]), { next: "ask_human" });
  is(next([row(1, "in_flight"), row(2, "not_delivered", refund("sent"))]), { next: "wait", until_ms: NOW + 1000, why: "in_flight" });
  is(next([row(1, "in_flight"), row(2, "not_delivered", refund("sent", { by_ms: DEAD + 9 }))]), { next: "wait", until_ms: DEAD });
  is(next([row(1, "in_flight"), row(2, "not_delivered", refund("sent", { by_ms: NOW }))]), { next: "ask_human", reason: "refund_late" });
});

test("3: a refund that is only promised or sent is still counted as spent", () => {
  is(next([row(1, "not_delivered", refund("sent", { units: "3000", tx: tx(1) }))]), { next: "wait", spent_units: "3000", remaining_units: "7000" });
});

test("3: a shop without refunds counts as spent and the next shop may be bought", () => {
  is(next([row(1, "not_delivered", refund("none"))]), { next: "buy", candidate_id: "c8", max_units: "3000", spent_units: "3000", remaining_units: "7000" });
});

test("4: a final refund gives back what it moved, and a partial one gives back a part", () => {
  is(next([row(1, "not_delivered", refund("final"))]), { next: "buy", spent_units: "0", remaining_units: "10000" });
  is(next([row(1, "not_delivered", refund("final", { units: "1" }))]), { next: "buy", spent_units: "2999", remaining_units: "7001" });
});

test("4: a refund that cannot be counted goes to a person, without amounts", () => {
  const two = (a, b) => next([row(1, "not_delivered", refund("final", { tx: a })), row(2, "not_delivered", refund("final", { tx: b }))]);
  const cases = [
    [next([row(1, "not_delivered", refund("final", { units: "3001" }))]), "refund_over_paid"],
    [next([row(1, "not_delivered", refund("final", { units: "0" }))]), "refund_unreadable"],
    [next([row(1, "not_delivered", refund("final", { tx: "" }))]), "refund_unreadable"],
    [two(tx(1), tx(1)), "refund_tx_reused"],
    [two(tx(1), tx(1).toUpperCase().replace("0X", "0x")), "refund_tx_reused"],
    [two(tx(1), tx(1).slice(2)), "refund_tx_reused"],
  ];
  for (const [got, reason] of cases) {
    is(got, { next: "ask_human", reason });
    assert.ok(!("spent_units" in got) && !("remaining_units" in got));
  }
  is(two(tx(1), tx(2)), { next: "buy" });
});

test("5: a price over the remaining budget or over the cap of one call is never bought", () => {
  const spent = [row(1, "not_delivered", refund("none"), { paid_units: "7000" })];
  is(next(spent, [cand(8, { price_units: "3000" })]), { next: "buy", max_units: "3000" });
  is(next(spent, [cand(8, { price_units: "3001" })]), { next: "stop", reason: "budget" });
  is(next([], [cand(8, { price_units: "5000" })]), { next: "buy", max_units: "5000" });
  is(next([], [cand(8, { price_units: "5001" })]), { next: "stop", reason: "budget" });
  is(next([], [cand(8, { price_units: "5001" }), cand(9)]), { next: "buy", candidate_id: "c9" });
  for (const o of [{ total_units: "0" }, { max_per_call_units: "0" }]) is(next([], undefined, o), { next: "stop", reason: "budget" });
  const over = (state, r = null) => next([row(1, state, r, { paid_units: "10001" })], [cand(8, { price_units: "1" })]);
  const amounts = { spent_units: "10001", remaining_units: "-1" };
  assert.deepEqual(over("not_delivered", refund("none")), { next: "stop", reason: "budget", ...amounts });
  is(over("delivered"), { next: "done", ...amounts });
  is(over("in_flight"), { next: "wait", why: "in_flight", ...amounts });
});

test("6: candidates that do not fit or were tried are left out", () => {
  const tried = [row(1, "not_delivered", refund("final"), { pay_to: `0x${"aB".repeat(20)}` })];
  const out = {
    network: { network: "eip155:42220" }, token: { token: pay(7) }, verdict: { verdict: "WARN" }, none: { verdict: undefined },
    free: { price_units: "0" }, decimal: { price_units: "3.5" }, number: { price_units: 3000 }, url: { url: "http://shop-8.example/x" },
    address: { pay_to: "shop" }, idNumber: { id: 8 }, idEmpty: { id: "" }, payeeBare: { pay_to: "aB".repeat(20) }, payee: { pay_to: `0x${"Ab".repeat(20)}` }, payeeX: { pay_to: `0X${"ab".repeat(20)}` },
    host: { url: "https://SHOP-1.example/other" }, dot: { url: "https://shop-1.example./x" }, port: { url: "https://shop-1.example:8443/x" }, id: { id: "c1" },
  };
  for (const [name, o] of Object.entries(out)) {
    is(next(tried, [cand(8, o)]), { next: "stop", reason: "no_candidate" });
    assert.equal(next(tried, [cand(8, o), cand(9)]).candidate_id, "c9", name);
  }
  is(next([], [cand(8, { token: TOK.toLowerCase() })]), { next: "buy" });
  is(next([row(1, "not_paid")], [cand(1, { id: "again" })]), { next: "stop", reason: "no_candidate" });
});

test("6: one address is one shop, written with or without 0x", () => {
  for (const d of ["1", "e", "3"]) {
    const tried = [row(1, "not_delivered", refund("none"), { pay_to: `0x${d.repeat(40)}` })];
    for (const pay_to of [d.repeat(40), d.toUpperCase().repeat(40)]) {
      is(next(tried, [cand(8, { pay_to })]), { next: "stop", reason: "no_candidate" });
      is(next([row(1, "not_paid", null, { pay_to })], [cand(8, { pay_to: `0x${d.repeat(40)}` })]), { next: "stop", reason: "no_candidate" });
    }
  }
  is(next([], [cand(8, { token: TOK.slice(2) })]), { next: "buy" });
});

test("6: rows that cannot be read are left out, and the list is read only when a shop is needed", () => {
  is(next([], [null, 5, "x", cand(9)]), { next: "buy", candidate_id: "c9" });
  is(next([], [null]), { next: "stop", reason: "no_candidate" });
  for (const list of [[null], [cand(8), cand(8)], null]) {
    is(next([row(1, "delivered")], list), { next: "done" });
    is(next([row(1, "in_flight")], list), { next: "wait" });
  }
});

test("6: a shop that refunds goes first, and otherwise the given order holds", () => {
  const list = [cand(6, { refundable: false }), cand(7, { refundable: "yes" }), cand(8), cand(9)];
  is(next([], list), { candidate_id: "c8" });
  is(next([], list.slice(0, 2)), { candidate_id: "c6" });
});

test("7: paid attempts are capped, and all tries at three times that", () => {
  const fin = (n) => row(n, "not_delivered", refund("final", { tx: tx(n) }));
  is(next([fin(1), row(2, "not_paid")], undefined, { max_attempts: 2 }), { next: "buy" });
  is(next([fin(1), fin(2)], undefined, { max_attempts: 2 }), { next: "stop", reason: "max_attempts" });
  is(next([1, 2, 3, 4, 5].map(fin), undefined, { max_attempts: 6 }), { next: "buy" });
  const none = (k) => Array.from({ length: k }, (_, i) => row(i + 1, "not_paid"));
  is(next(none(5), undefined, { max_attempts: 2 }), { next: "buy" });
  is(next(none(6), undefined, { max_attempts: 2 }), { next: "stop", reason: "max_tries" });
});

test("8: after the deadline nothing new is bought, and a refund is still waited for", () => {
  is(next([], undefined, {}, DEAD), { next: "buy" });
  is(next([], undefined, {}, DEAD + 1), { next: "stop", reason: "deadline" });
  is(next([row(1, "not_delivered", refund("sent", { by_ms: DEAD + 9 }))], undefined, {}, DEAD + 1), { next: "wait", until_ms: DEAD + 9 });
});

test("9: input that cannot be read stops the job, and never throws", () => {
  const bad = [
    next([], undefined, { total_units: "0100" }), next([], undefined, { max_per_call_units: "-1" }),
    next([], undefined, { total_units: "1".repeat(79) }), next([], undefined, { max_attempts: 0 }),
    next([], undefined, { max_attempts: 1.5 }), next([], undefined, { deadline_ms: NaN }), next([], undefined, { token: "USDC" }),
    next([], undefined, { id: "" }), next([], undefined, { network: "" }), next([], undefined, {}, NaN), next([], undefined, {}, -1), next([], undefined, {}, "1"),
    next([], [cand(8), cand(9, { id: "c8" })]),
    next([row(1, "not_paid"), row(2, "not_paid", null, { candidate_id: "c1" })]),
    next([row(1, "paid")]), next([row(1, "in_flight", null, { paid_units: "0" })]), next([row(1, "not_paid", null, { paid_units: "5" })]),
    next([row(1, "not_delivered", refund("maybe"))]), next([row(1, "not_delivered", refund("final", { units: "1.0" }))]),
    next([row(1, "not_delivered", refund("sent", { by_ms: Infinity }))]), next([row(1, "not_delivered", refund("final", { tx: null }))]),
    next([row(1, "not_delivered", undefined)].map((a) => ({ ...a, refund: undefined }))),
    next([row(1, "not_paid", null, { pay_to: "x" })]), next([row(1, "not_paid", null, { url: "x" })]),
    planNext(undefined, { nowMs: NOW }), planNext({ goal: goal(), attempts: null, candidates: [] }, { nowMs: NOW }),
    planNext({ goal: goal(), attempts: [], candidates: null }, { nowMs: NOW }), planNext({ goal: goal(), attempts: [], candidates: [] }, undefined),
  ];
  bad.forEach((got, i) => assert.deepEqual(got, { next: "stop", reason: "invalid_input" }, `case ${i}`));
});

test("9: a base58 address keeps its case, and the input is not changed", () => {
  const A = "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z";
  const g = { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" };
  const c = (o) => cand(8, { ...g, ...o });
  is(next([row(1, "not_paid", null, { pay_to: A })], [c({ pay_to: A })], g), { reason: "no_candidate" });
  is(next([row(1, "not_paid", null, { pay_to: A })], [c({ pay_to: A.replace("A", "a") })], g), { next: "buy" });
  const freeze = (v) => (v && typeof v === "object" ? Object.freeze(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, freeze(x)]))) : v);
  const attempts = Object.freeze([freeze(row(1, "not_delivered", refund("final")))]);
  is(planNext({ goal: freeze(goal()), attempts, candidates: Object.freeze([freeze(cand(8, { refundable: false })), freeze(cand(9))]) }, { nowMs: NOW }), { next: "buy", candidate_id: "c9" });
});

test("10: no candidate and no budget are told apart", () => {
  is(next([], []), { next: "stop", reason: "no_candidate" });
  is(next([], [cand(8)], { total_units: "2999" }), { next: "stop", reason: "budget" });
});

test("every pair of two attempts keeps the rules", () => {
  const states = ["not_paid", "in_flight", "delivered", "not_delivered", "unknown"];
  const refunds = [null, "none", "promised", "sent", "final", "unknown"];
  let buys = 0;
  for (const s1 of states) for (const r1 of refunds) for (const s2 of states) for (const r2 of refunds) {
    const of = (n, s, r) => row(n, s, r === null ? null : refund(r, { tx: r === "final" ? tx(n) : "", units: r === "final" && s !== "not_paid" ? "1000" : r === "final" ? "0" : "0" }));
    const attempts = [of(1, s1, r1), of(2, s2, r2)];
    const got = next(attempts, [cand(1), cand(2), cand(8, { price_units: "4000" })]);
    const label = `${s1}/${r1} ${s2}/${r2} ${JSON.stringify(got)}`;
    assert.notEqual(got.reason, "invalid_input", label);
    const open = attempts.some((a) => ["in_flight", "unknown", "delivered"].includes(a.state)
      || (a.state === "not_delivered" && !["none", "final"].includes(a.refund?.state)));
    if (open) assert.notEqual(got.next, "buy", label);
    if (got.next === "buy") {
      buys += 1;
      assert.equal(got.candidate_id, "c8", label);
      assert.ok(BigInt(got.max_units) <= BigInt(got.remaining_units), label);
    }
    if (got.spent_units !== undefined) {
      const paid = attempts.reduce((n, a) => n + BigInt(a.paid_units), 0n);
      assert.ok(BigInt(got.spent_units) >= 0n && BigInt(got.spent_units) <= paid, label);
      assert.equal(BigInt(got.spent_units) + BigInt(got.remaining_units), 10000n, label);
    }
  }
  assert.ok(buys >= 8, `${buys}`);
});

test("10,000 random jobs: money out never passes the budget, and every job ends", () => {
  let s = 0xdecaf;
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const int = (n) => Math.floor(rand() * n);
  const ends = {};
  for (let i = 0; i < 10_000; i += 1) {
    const g = goal({ total_units: String(3000 + int(9000)), max_per_call_units: String(2000 + int(4000)), max_attempts: 1 + int(5) });
    const shops = Array.from({ length: 1 + int(8) }, (_, k) => cand(k + 1, { price_units: String(1 + int(6000)), refundable: rand() < 0.6 }));
    const total = BigInt(g.total_units);
    const attempts = [];
    let now = NOW;
    let out = 0n; // What really left the wallet, less what really came back.
    let end = null;
    for (let step = 0; step < 60 && !end; step += 1) {
      const got = planNext({ goal: g, attempts: structuredClone(attempts), candidates: shops }, { nowMs: now });
      if (got.next === "buy") {
        const shop = shops.find((c) => c.id === got.candidate_id);
        assert.equal(got.max_units, shop.price_units);
        assert.ok(BigInt(got.max_units) <= BigInt(g.max_per_call_units));
        assert.ok(!attempts.some((a) => a.candidate_id === shop.id));
        const a = { candidate_id: shop.id, url: shop.url, pay_to: shop.pay_to, paid_units: shop.price_units, state: "in_flight", refund: null };
        attempts.push(a);
        out += BigInt(shop.price_units);
        assert.ok(out <= total, `job ${i}: ${out} of ${total}`);
      } else if (got.next === "wait") {
        now += 1 + int(got.until_ms - now);
        for (const a of attempts) {
          if (a.state === "in_flight") {
            const roll = rand();
            if (roll < 0.15) { a.state = "not_paid"; out -= BigInt(a.paid_units); a.paid_units = "0"; }
            else if (roll < 0.3) a.state = "delivered";
            else if (roll < 0.35) a.state = "unknown";
            else if (roll < 0.9) {
              a.state = "not_delivered";
              a.refund = shops.find((c) => c.id === a.candidate_id).refundable ? { state: "promised", units: "0", tx: "", by_ms: now + 1 + int(9000) } : { state: "none", units: "0", tx: "", by_ms: 0 };
            }
          } else if (a.refund?.state === "promised" && rand() < 0.7) {
            const back = rand() < 0.3 ? 1n + BigInt(int(Number(a.paid_units))) : BigInt(a.paid_units);
            a.refund = { state: "final", units: String(back), tx: tx(`${i}f${attempts.indexOf(a)}`), by_ms: 0 };
            out -= back;
          }
        }
      } else {
        if (got.spent_units !== undefined && got.next !== "ask_human") assert.equal(got.spent_units, String(out), `job ${i}`);
        end = got.next === "done" ? "done" : got.reason;
      }
    }
    assert.ok(end, `job ${i} did not end`);
    ends[end] = (ends[end] ?? 0) + 1;
  }
  for (const k of ["done", "budget", "no_candidate", "max_attempts", "attempt_unknown"]) assert.ok(ends[k] > 50, JSON.stringify(ends));
});
