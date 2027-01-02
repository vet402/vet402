import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLOCK_SLACK_MS, purchaseSheet } from "../dist/purchase-sheet/sheet.js";

const T = 1_800_000_000_000;
const A = (c) => `0x${c.repeat(40)}`;
const H = (c) => `0x${c.repeat(64)}`;
const full = () => ({
  offer: { url: "https://shop.example/v1/q?a=1", method: "GET", network: "eip155:8453", asset: A("a"), pay_to: A("b"), amount: "1000", at_ms: T },
  decision: { url: "https://shop.example/v1/q?a=1", method: "GET", network: "eip155:8453", verdict: "ALLOW", as_of_ms: T + 1_000, signature: "valid" },
  approval: { network: "eip155:8453", asset: A("a"), pay_to: A("b"), max_amount: "1000", tx: H("c"), at_ms: T + 2_000, signature: "valid" },
  payment: { network: "eip155:8453", tx: H("c"), asset: A("a"), from: A("d"), to: A("b"), amount: "1000", at_ms: T + 3_000, final: true },
  answer: { status: 200, sha256: "e".repeat(64), bytes: 12, at_ms: T + 4_000 },
  delivery_proof: { url: "https://shop.example/v1/q?a=1", tx: H("c"), body_sha256: "e".repeat(64), at_ms: T + 4_000, signature: "valid" },
  refund: { network: "eip155:8453", tx: H("f"), asset: A("a"), from: A("b"), to: A("d"), amount: "1000", at_ms: T + 9_000, final: true },
});
const PARTS = Object.keys(full());
const sheet = (input) => { const r = purchaseSheet(input); assert.equal(r.ok, true, JSON.stringify(r)); return r.sheet; };
const edit = (part, patch, base = full()) => ({ ...base, [part]: typeof patch === "object" && patch !== null ? { ...base[part], ...patch } : patch });
const row = (s, part) => s.lines[PARTS.indexOf(part)];

describe("purchaseSheet", () => {
  it("a full set agrees on every line and returns the whole amount", () => {
    const s = sheet(full());
    assert.deepEqual(s.lines.map((l) => [l.part, l.state]), PARTS.map((p) => [p, "agrees"]));
    assert.deepEqual([s.v, s.outcome, s.paid_units, s.returned_units, s.kept_by_shop_units], [1, "refunded", "1000", "1000", "0"]);
    assert.deepEqual(row(s, "offer").compared, []);
    assert.deepEqual(row(s, "approval").compared, ["network", "asset", "pay_to", "max_amount", "at_ms", "tx"]);
    assert.deepEqual(row(s, "delivery_proof").compared, ["url", "at_ms", "tx", "body_sha256"]);
  });

  it("changing one field of one part names that field on that line only, and contradicts", () => {
    const cases = [
      ["decision", "url", "https://shop.example/v1/q?a=2"], ["decision", "method", "POST"], ["decision", "network", "eip155:1"],
      ["decision", "signature", "invalid"],
      ["approval", "network", "eip155:1"], ["approval", "asset", A("9")], ["approval", "pay_to", A("9")], ["approval", "tx", H("9")],
      ["approval", "max_amount", "999"], ["approval", "signature", "invalid"],
      ["answer", "at_ms", T - 1],
      ["delivery_proof", "url", "https://other.example/"], ["delivery_proof", "tx", H("9")], ["delivery_proof", "body_sha256", "1".repeat(64)],
      ["delivery_proof", "signature", "invalid"], ["delivery_proof", "at_ms", T - CLOCK_SLACK_MS - 1],
      ["refund", "network", "eip155:1"], ["refund", "asset", A("9")], ["refund", "from", A("9")], ["refund", "to", A("9")],
      ["refund", "amount", "1001"], ["refund", "tx", H("c")], ["refund", "at_ms", T + 2_999],
      ["decision", "as_of_ms", T + 3_001 + CLOCK_SLACK_MS], ["approval", "at_ms", T + 3_001 + CLOCK_SLACK_MS],
    ];
    for (const [part, field, value] of cases) {
      const s = sheet(edit(part, { [field]: value }));
      assert.deepEqual([s.outcome, row(s, part).state, row(s, part).differs], ["contradicts", "differs", [field]], `${part}.${field}`);
      for (const p of PARTS) if (p !== part) assert.equal(row(s, p).state, "agrees", `${part}.${field} changed ${p}`);
    }
  });

  it("a payment that differs from the offer shows no paid amount", () => {
    for (const [field, value] of [["network", "eip155:1"], ["asset", A("9")], ["to", A("9")], ["amount", "1001"], ["amount", "999"], ["at_ms", T - CLOCK_SLACK_MS - 1]]) {
      const s = sheet(edit("payment", { [field]: value }));
      assert.ok(row(s, "payment").differs.includes(field), field);
      assert.deepEqual([s.outcome, s.paid_units, s.kept_by_shop_units], ["contradicts", null, null], field);
    }
  });

  it("the edges pass: the exact maximum, a clock apart by the slack, a refund in the same second", () => {
    assert.equal(row(sheet(edit("approval", { max_amount: "1000" })), "approval").state, "agrees");
    assert.equal(row(sheet(edit("approval", { tx: null })), "approval").compared.includes("tx"), false);
    assert.equal(row(sheet(edit("decision", { as_of_ms: T + 3_000 + CLOCK_SLACK_MS })), "decision").state, "agrees");
    assert.equal(row(sheet(edit("approval", { at_ms: T + 3_000 + CLOCK_SLACK_MS })), "approval").state, "agrees");
    assert.equal(row(sheet(edit("payment", { at_ms: T - CLOCK_SLACK_MS })), "payment").state, "agrees");
    assert.equal(row(sheet(edit("delivery_proof", { at_ms: T - CLOCK_SLACK_MS })), "delivery_proof").state, "agrees");
    assert.equal(row(sheet(edit("refund", { at_ms: T + 3_000 })), "refund").state, "agrees");
    assert.equal(row(sheet(edit("answer", { at_ms: T })), "answer").state, "agrees");
  });

  it("a part whose signature or finality is open is not_checked, and its amount is unknown", () => {
    for (const part of ["decision", "approval", "delivery_proof"]) assert.equal(row(sheet(edit(part, { signature: "not_checked" })), part).state, "not_checked");
    const pay = sheet(edit("payment", { final: false }));
    assert.deepEqual([pay.outcome, pay.paid_units, pay.kept_by_shop_units], ["not_proven", null, null]);
    const ref = sheet(edit("refund", { final: false }));
    assert.deepEqual([row(ref, "refund").state, ref.outcome, ref.returned_units, ref.kept_by_shop_units], ["not_checked", "delivered", null, null]);
    // A difference is worse than an open check.
    assert.equal(row(sheet(edit("refund", { final: false, amount: "1001" })), "refund").state, "differs");
  });

  it("outcomes: partly refunded, delivered, not delivered, answer unknown, not proven", () => {
    const part = sheet(edit("refund", { amount: "1" }));
    assert.deepEqual([part.outcome, part.returned_units, part.kept_by_shop_units], ["partly_refunded", "1", "999"]);
    const none = { ...full(), refund: "none" };
    const s = sheet(none);
    assert.deepEqual([row(s, "refund").state, s.outcome, s.returned_units, s.kept_by_shop_units], ["none_found", "delivered", "0", "1000"]);
    for (const [status, outcome] of [[199, "paid_not_delivered"], [200, "delivered"], [299, "delivered"], [300, "paid_not_delivered"], [500, "paid_not_delivered"]]) {
      const one = sheet(edit("answer", { status }, none));
      assert.deepEqual([one.outcome, row(one, "answer").state], [outcome, "agrees"], String(status));
    }
    const noHash = row(sheet(edit("answer", { sha256: null, bytes: null })), "delivery_proof");
    assert.deepEqual([noHash.state, noHash.compared.includes("body_sha256")], ["agrees", false], "an unknown body is not compared");
    assert.equal(sheet({ ...none, answer: null }).outcome, "paid_answer_unknown");
    assert.equal(sheet({ ...none, payment: null }).outcome, "not_proven");
  });

  it("nobody looked for a refund: the returned amount is unknown, and is not written as 0", () => {
    const s = sheet({ ...full(), refund: null });
    assert.deepEqual([row(s, "refund").state, s.outcome, s.paid_units, s.returned_units, s.kept_by_shop_units], ["missing", "delivered", "1000", null, null]);
  });

  it("with any one or two parts missing, what cannot be compared is left out of `compared`", () => {
    const needs = { payment: [["decision", "as_of_ms"], ["approval", "at_ms"], ["approval", "tx"], ["delivery_proof", "tx"]], answer: [["delivery_proof", "body_sha256"]] };
    const optional = PARTS.slice(1);
    for (const a of optional) for (const b of optional) {
      const s = sheet({ ...full(), [a]: null, [b]: null });
      for (const gone of new Set([a, b])) {
        assert.deepEqual(row(s, gone), { part: gone, state: "missing", compared: [], differs: [] });
        for (const [part, field] of needs[gone] ?? []) assert.equal(row(s, part).compared.includes(field), false, `${gone} ${part}.${field}`);
      }
      assert.notEqual(s.outcome, "contradicts");
      if (a === "payment" || b === "payment") {
        assert.deepEqual([s.outcome, s.paid_units, s.kept_by_shop_units, s.returned_units], ["not_proven", null, null, null]);
        if (a !== "refund" && b !== "refund") assert.equal(row(s, "refund").state, "not_checked");
      }
    }
  });

  it("the hash ignores key order and the case of EVM ids, and moves with every value", () => {
    const base = sheet(full()).sheet_sha256;
    const up = (v) => (typeof v === "string" && /^0x[0-9a-f]+$/.test(v) ? `0x${v.slice(2).toUpperCase()}` : v);
    const mixed = Object.fromEntries(Object.entries(full()).reverse().map(([p, o]) => [p, Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, up(v)]))]));
    assert.equal(sheet(mixed).sheet_sha256, base);
    assert.equal(sheet(mixed).outcome, "refunded");
    for (const [part, field, value] of [["offer", "pay_to", `0X${"B".repeat(40)}`], ["approval", "tx", `0X${"C".repeat(64)}`]]) {
      const one = sheet(edit(part, { [field]: value }));
      assert.deepEqual([one.outcome, one.paid_units, one.sheet_sha256], ["refunded", "1000", base], `${part}.${field}`);
    }
    const seen = new Set([base]);
    for (const part of PARTS) for (const [k, v] of Object.entries(full()[part])) {
      const next = typeof v === "number" ? (k === "status" ? 201 : v + 1) : typeof v === "boolean" ? !v : k === "signature" ? "not_checked" : k === "network" ? "eip155:1"
        : k === "method" ? "PUT" : k === "url" ? `${v}0` : /amount/.test(k) ? "77" : k === "verdict" ? "WARN" : v.slice(0, -1) + "7";
      seen.add(sheet(edit(part, { [k]: next })).sheet_sha256);
    }
    assert.equal(seen.size, 1 + PARTS.reduce((n, p) => n + Object.keys(full()[p]).length, 0));
  });

  it("base58 ids keep their case", () => {
    const sol = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    const one = full();
    for (const p of ["offer", "decision", "approval", "payment", "refund"]) one[p].network = sol;
    one.offer.pay_to = one.approval.pay_to = one.payment.to = one.refund.from = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    assert.equal(sheet(one).outcome, "refunded");
    one.payment.to = one.payment.to.toLowerCase();
    assert.ok(row(sheet(one), "payment").differs.includes("to"));
  });

  it("amounts beyond 2^53 are exact", () => {
    const one = full();
    one.offer.amount = one.payment.amount = one.approval.max_amount = "9".repeat(78);
    one.refund.amount = "9".repeat(77) + "8";
    assert.deepEqual([sheet(one).outcome, sheet(one).kept_by_shop_units], ["partly_refunded", "1"]);
  });

  it("a bad input is refused by name, without throwing and without changing the input", () => {
    const bad = [
      [null, "input"], [[], "input"], ["x", "input"], [{ ...full(), extra: 1 }, "unknown:extra"], [{ ...full(), offer: null }, "offer"],
      [{ ...full(), payment: undefined }, "payment"], [{ ...full(), payment: "none" }, "payment"], [{ ...full(), refund: "None" }, "refund"], [{ ...full(), answer: [] }, "answer"],
      [edit("offer", { more: 1 }), "offer.more"], [edit("offer", { amount: "0" }), "offer.amount"], [edit("offer", { amount: 1000 }), "offer.amount"],
      [edit("offer", { amount: "01" }), "offer.amount"], [edit("offer", { amount: "1\n" }), "offer.amount"], [edit("payment", { amount: "0" }), "payment.amount"],
      [edit("refund", { amount: "0" }), "refund.amount"], [edit("offer", { url: "http://shop.example/" }), "offer.url"], [edit("offer", { url: "https://shop.example/#a" }), "offer.url"],
      [edit("offer", { url: "https://" }), "offer.url"], [edit("offer", { network: "base" }), "offer.network"], [edit("offer", { method: "get" }), "offer.method"],
      [edit("offer", { at_ms: 1.5 }), "offer.at_ms"], [edit("offer", { at_ms: -1 }), "offer.at_ms"], [edit("offer", { at_ms: NaN }), "offer.at_ms"], [edit("answer", { bytes: -0 }), "answer.bytes"],
      [edit("answer", { status: 99 }), "answer.status"], [edit("answer", { status: 600 }), "answer.status"], [edit("answer", { sha256: "E".repeat(64) }), "answer.sha256"],
      [edit("decision", { signature: true }), "decision.signature"], [edit("payment", { final: "true" }), "payment.final"], [edit("payment", { tx: "" }), "payment.tx"],
    ];
    for (const [input, name] of bad) {
      const before = JSON.stringify(input);
      const r = purchaseSheet(input);
      assert.equal(r.ok, false, name);
      assert.ok(r.problems.includes(name), `${name}: ${r.problems}`);
      assert.equal(JSON.stringify(input), before);
    }
    for (const edge of [{ status: 100 }, { status: 599 }, { bytes: 0 }, { bytes: null }, { sha256: null }]) assert.equal(purchaseSheet(edit("answer", edge)).ok, true, JSON.stringify(edge));
    const trap = full();
    Object.defineProperty(trap.payment, "amount", { enumerable: true, get() { throw new Error("x"); } });
    assert.deepEqual(purchaseSheet(trap), { ok: false, problems: ["input"] });
    const frozen = full();
    for (const p of PARTS) Object.freeze(frozen[p]);
    assert.equal(purchaseSheet(Object.freeze(frozen)).ok, true);
  });

  it("property: 5,000 random sheets keep the amounts and the outcome in step", () => {
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const pick = (list) => list[rnd(list.length)];
    const seen = {};
    for (let i = 0; i < 5_000; i++) {
      const one = full();
      for (let k = rnd(3); k > 0; k--) {
        const part = pick(PARTS);
        if (part !== "offer" && rnd(3) === 0) { one[part] = part === "refund" && rnd(2) ? "none" : null; continue; }
        if (typeof one[part] !== "object" || one[part] === null) continue;
        const field = pick(Object.keys(one[part]));
        const other = { amount: ["1", "999", "1001"], max_amount: ["0", "5000"], final: [false], signature: ["invalid", "not_checked"], status: [404, 204], at_ms: [T - 90_000, T + 90_000], as_of_ms: [T + 90_000], tx: [H("1"), H("c")], from: [A("1")], to: [A("1")] }[field];
        if (other) one[part][field] = pick(other);
      }
      const s = sheet(one);
      seen[s.outcome] = (seen[s.outcome] ?? 0) + 1;
      if (!["contradicts", "not_proven"].includes(s.outcome)) { assert.equal(row(s, "payment").state, "agrees"); assert.equal(s.paid_units, one.payment.amount); }
      if (s.outcome !== "contradicts") assert.ok(s.lines.every((l) => l.differs.length === 0));
      if (s.paid_units !== null && s.returned_units !== null) {
        assert.equal(BigInt(s.kept_by_shop_units) + BigInt(s.returned_units), BigInt(s.paid_units));
        assert.ok(BigInt(s.kept_by_shop_units) >= 0n || s.outcome === "contradicts");
      } else assert.equal(s.kept_by_shop_units, null);
      if (s.returned_units === "0") assert.equal(one.refund, "none");
    }
    assert.equal(Object.keys(seen).length, 7, JSON.stringify(seen));
  });
});
