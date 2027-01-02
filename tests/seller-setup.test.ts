// S11: 売り手の設定の並びと、次にやる事 1 つ（純関数）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { sellerSetup, type SellerSetupInput, type SetupPart } from "@/lib/seller-setup/plan";

const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SHOP = `0x${"aB".repeat(20)}`;
const OTHER = `0x${"cd".repeat(20)}`;
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const T = 1_000_000;
const offer = (o = {}) => ({ network: BASE, asset: USDC, pay_to: SHOP, amount: "10000", ...o });
const terms = (o = {}) => ({ problems: [], offers: [offer({ pay_to: OTHER }), offer()], changed_at_ms: T, ...o });
const protect = (o = {}) => ({ registered: true, takes_new: true, pay_to: SHOP.toLowerCase(), network: BASE, changed_at_ms: T + 1, ...o });
const buy = (o = {}) => ({ network: BASE, asset: USDC.toLowerCase(), pay_to: SHOP.toLowerCase(), delivered: true, bought_at_ms: T + 4, ...o });
const all = (o: object = {}) => ({
  now_ms: T + 100, terms: terms(), protect: protect(), receipts: { issued: true, changed_at_ms: T + 2 }, invoices: { page_url: "https://pay.example/1", changed_at_ms: T + 3 }, test_buy: buy(), ...o,
}) as SellerSetupInput;
const plan = (o: object = {}) => {
  const r = sellerSetup(all(o));
  assert.ok(r.ok, JSON.stringify(r));
  return { next: r.next, of: (part: SetupPart) => { const s = r.steps.find((x) => x.part === part)!; return [s.state, s.reason]; }, steps: r.steps };
};

test("a new shop goes through the five parts in order, one at a time", () => {
  let now: object = {
    terms: terms({ problems: ["no_402"], offers: [] }), protect: protect({ registered: false, pay_to: null, network: null }),
    receipts: { issued: false, changed_at_ms: 0 }, invoices: { page_url: null, changed_at_ms: 0 }, test_buy: null,
  };
  const done = all();
  for (const part of ["terms", "protect", "receipts", "invoices", "test_buy"] as const) {
    assert.deepEqual(plan(now).next, { part, action: "do" });
    now = { ...now, [part]: done[part] };
  }
  assert.deepEqual(plan(now).next, { done: true });
  assert.deepEqual(plan(now).steps.map((s) => s.state), Array(5).fill("done"));
});

test("terms: nothing else is asked for before they are right, and what was done stays done", () => {
  for (const [bad, reason] of [[terms({ problems: ["x"] }), "terms_have_problems"], [terms({ offers: [] }), "no_offer"]] as const) {
    const p = plan({ terms: bad, receipts: { issued: false, changed_at_ms: 0 }, test_buy: null });
    assert.deepEqual([p.of("terms"), p.of("receipts"), p.of("invoices"), p.of("test_buy"), p.next], [["todo", reason], ["blocked", "needs_terms"], ["done", "ok"], ["blocked", "needs_terms"], { part: "terms", action: "do" }]);
  }
});

test("protect: done only for a registration that pays the wallet of one offer on its chain", () => {
  const of = (o: object, t = terms()) => plan({ protect: protect(o), terms: t }).of("protect");
  assert.deepEqual(of({ network: "base" }), ["done", "ok"]);
  assert.deepEqual(of({ registered: false }), ["todo", "not_registered"]);
  assert.deepEqual(of({ registered: false, takes_new: false }), ["not_open", "takes_no_new_shops"]);
  assert.deepEqual(of({ takes_new: false }), ["done", "ok"]);
  for (const o of [{ pay_to: `0x${"ef".repeat(20)}` }, { network: "eip155:42220" }, { pay_to: null }, { network: null }]) assert.deepEqual(of(o), ["todo", "pays_another_wallet"]);
  const mixed = terms({ offers: [offer({ network: "eip155:42220" }), offer({ pay_to: OTHER })] });
  assert.deepEqual(of({}, mixed), ["todo", "pays_another_wallet"], "the wallet of one offer on the chain of another");
  const sol = terms({ offers: [offer({ network: SOL, pay_to: "7nYBk", asset: "EPjF" })] });
  assert.deepEqual([of({ network: SOL, pay_to: "7nYBk" }, sol), of({ network: SOL, pay_to: "7nYBK" }, sol)], [["done", "ok"], ["todo", "pays_another_wallet"]]);
});

test("test purchase: delivered, for a current offer, and after the last change of the done parts", () => {
  const of = (o: object, rest = {}) => plan({ test_buy: buy(o), ...rest }).of("test_buy");
  assert.deepEqual(of({ delivered: false }), ["todo", "not_delivered"]);
  for (const o of [{ network: "eip155:42220" }, { asset: OTHER }, { pay_to: `0x${"ef".repeat(20)}` }]) assert.deepEqual(of(o), ["todo", "not_a_current_offer"]);
  const at = (part: string, changed_at_ms: number) => ({ [part]: { ...(all() as unknown as Record<string, object>)[part], changed_at_ms } });
  for (const part of ["terms", "protect", "receipts", "invoices"]) {
    assert.deepEqual(of({}, at(part, T + 4)), ["todo", "older_than_last_change"], part);
    assert.deepEqual(of({}, at(part, T + 3)), ["done", "ok"], part);
  }
  assert.deepEqual(of({}, { ...at("invoices", T + 9), skip: ["invoices"] }), ["done", "ok"], "a skipped part is not waited for");
});

test("unread is asked for again in its turn, and never counted", () => {
  for (const part of ["protect", "receipts", "invoices", "test_buy"] as const) {
    const p = plan({ [part]: "unread" });
    assert.deepEqual([p.of(part), p.next], [["unread", "unread"], { part, action: "read_again" }]);
  }
  const p = plan({ terms: "unread", receipts: { issued: false, changed_at_ms: 0 } });
  assert.deepEqual([p.of("terms"), p.of("protect"), p.of("receipts"), p.of("test_buy"), p.next], [["unread", "unread"], ["unread", "unread"], ["blocked", "needs_terms"], ["unread", "unread"], { part: "terms", action: "read_again" }]);
  assert.deepEqual(plan({ invoices: "unread", protect: protect({ registered: false }) }).next, { part: "protect", action: "do" });
  assert.deepEqual(plan({ receipts: "unread", invoices: "unread", test_buy: null }).next, { part: "test_buy", action: "do" }, "an unread part does not hide the purchase to ask for");
});

test("parts that are not open or were skipped are passed over", () => {
  const p = plan({ protect: "not_open", receipts: "not_open", invoices: { page_url: null, changed_at_ms: 0 }, skip: ["invoices"] });
  assert.deepEqual([p.of("protect"), p.of("receipts"), p.of("invoices"), p.next], [["not_open", "not_open"], ["not_open", "not_open"], ["not_open", "skipped"], { done: true }]);
  assert.deepEqual(plan({ receipts: { issued: false, changed_at_ms: 0 }, skip: ["receipts"] }).of("receipts"), ["not_open", "skipped"]);
});

test("the input is read once", () => {
  let reads = 0;
  let inner = 0;
  const flips = { changed_at_ms: 0, get issued() { return (inner += 1) === 1; } };
  const f = sellerSetup({ ...all(), receipts: flips });
  assert.ok(f.ok);
  assert.deepEqual([inner, f.steps.find((s) => s.part === "receipts")?.state], [1, "done"]);
  const r = sellerSetup({ ...all(), get test_buy() { return (reads += 1) === 1 ? null : buy(); } });
  assert.ok(r.ok);
  assert.deepEqual([reads, r.next], [1, { part: "test_buy", action: "do" }]);
});

test("input that cannot be used names the fields and no values", () => {
  const ng = (o: unknown) => { const r = sellerSetup(o); assert.ok(!r.ok); return r.problems; };
  for (const o of [null, undefined, 1, [], () => 1, { get now_ms() { throw new Error("secret"); } }]) assert.deepEqual(ng(o), ["input"]);
  for (const [o, field] of [
    [{ now_ms: 1.5 }, "now_ms"], [{ terms: "not_open" }, "terms"], [{ terms: terms({ changed_at_ms: T + 101 }) }, "terms"], [{ terms: terms({ offers: [offer({ pay_to: "" })] }) }, "terms"], [{ terms: terms({ offers: [null] }) }, "terms"],
    [{ protect: protect({ registered: "yes" }) }, "protect"], [{ protect: protect({ more: 1 }) }, "protect"], [{ protect: null }, "protect"], [{ protect: protect({ changed_at_ms: T + 101 }) }, "protect"],
    [{ receipts: { issued: true } }, "receipts"], [{ invoices: { page_url: "", changed_at_ms: 0 } }, "invoices"], [{ invoices: { page_url: null, changed_at_ms: -1 } }, "invoices"],
    [{ test_buy: buy({ bought_at_ms: T + 101 }) }, "test_buy"], [{ test_buy: buy({ bought_at_ms: NaN }) }, "test_buy"], [{ test_buy: undefined }, "test_buy"], [{ test_buy: "not_open" }, "test_buy"],
    [{ skip: ["terms"] }, "skip"], [{ skip: "invoices" }, "skip"], [{ secret_word: 1 }, "unknown_field"],
  ] as const) assert.ok(ng(all(o)).includes(field), `${field} ${JSON.stringify(o)}`);
  assert.deepEqual(ng(all({ now_ms: 1.5 })), ["now_ms"], "the other parts are not blamed for the clock");
  assert.deepEqual(ng({ ...all(), now_ms: 100n }), ["now_ms"]);
  assert.deepEqual(ng({ ...all(), receipts: () => true }), ["receipts"]);
  assert.deepEqual(ng({ ...all(), invoices: Symbol("x") }), ["invoices"]);
  // skip may be left out, so one that cannot be copied must not read as left out.
  const loop: unknown[] = ["receipts"];
  loop.push(loop);
  const thrower = Object.defineProperty(["invoices"], "1", { enumerable: true, get() { throw new Error("secret"); } });
  for (const skip of [() => true, Symbol("s"), loop, thrower]) assert.deepEqual(ng({ ...all(), skip }), ["skip"]);
  assert.equal(sellerSetup({ ...all(), skip: undefined } as never).ok, true);
  // A list with a named field or a hole, and a field whose value is undefined, are not the documented shape.
  const named = (list: unknown[], value: unknown) => Object.assign(list, { extra: value });
  const hole = Object.assign(new Array(2), { 0: "invoices" });
  const holeAndName = Object.assign(new Array(2), { 0: "invoices", extra: 1 });
  for (const value of [1, undefined]) {
    assert.deepEqual(ng(all({ terms: terms({ problems: named([], value) }) })), ["terms"]);
    assert.deepEqual(ng(all({ terms: terms({ offers: named([offer()], value) }) })), ["terms"]);
    assert.deepEqual(ng(all({ terms: terms({ offers: [{ ...offer(), extra: value }] }) })), ["terms"]);
    assert.deepEqual(ng(all({ skip: named(["invoices"], value) })), ["skip"]);
    for (const part of ["terms", "protect", "receipts", "invoices", "test_buy"] as const) assert.deepEqual(ng(all({ [part]: { ...(all() as unknown as Record<string, object>)[part], extra: value } })), [part]);
    assert.deepEqual(ng({ ...all(), extra: value }), ["unknown_field"]);
  }
  for (const skip of [new Array(1), hole, holeAndName]) assert.deepEqual(ng(all({ skip })), ["skip"]);
  // The name of the extra field must not stand in for the missing places.
  const field = (list: unknown[], name: string) => Object.defineProperty(list, name, { enumerable: true, value: 1 });
  for (const list of [field([], ""), field(Object.assign(["invoices"], { length: 3 }), "1,2"), field(Object.assign(["invoices"], { length: 2 }), "x"), field(new Array(3), "0,1,2")]) assert.deepEqual(ng(all({ skip: list })), ["skip"]);
  for (const list of [field(Object.assign([offer()], { length: 3 }), "1,2"), field(Object.assign([offer()], { length: 2 }), "x")]) assert.deepEqual(ng(all({ terms: terms({ offers: list }) })), ["terms"]);
});

test("property: 5,000 random shops", () => {
  let seed = 7;
  const pick = <V,>(...xs: V[]): V => xs[(seed = (seed * 48271) % 2147483647) % xs.length];
  const t = () => T + pick(0, 1, 2, 3, 4, 5);
  let ends = 0;
  for (let i = 0; i < 5000; i += 1) {
    const input = all({
      terms: pick<unknown>("unread", terms({ changed_at_ms: t() }), terms({ changed_at_ms: t() }), terms({ problems: ["x"] }), terms({ offers: [] })),
      protect: pick<unknown>("unread", "not_open", protect({ changed_at_ms: t() }), protect({ changed_at_ms: t(), registered: false, takes_new: pick(true, false) }), protect({ pay_to: null })),
      receipts: pick<unknown>("unread", "not_open", { issued: pick(true, false), changed_at_ms: t() }, { issued: true, changed_at_ms: t() }),
      invoices: pick<unknown>("unread", "not_open", { page_url: pick(null, "https://x"), changed_at_ms: t() }, { page_url: "https://x", changed_at_ms: t() }),
      test_buy: pick<unknown>(null, "unread", buy({ delivered: false }), buy({ bought_at_ms: t() + 1 }), buy({ bought_at_ms: T + 9 })),
      skip: pick([], ["receipts"], ["invoices"], undefined),
    });
    const before = JSON.stringify(input);
    const r = sellerSetup(input);
    assert.ok(r.ok);
    assert.equal(JSON.stringify(input), before);
    const open = r.steps.filter((s) => s.state !== "not_open");
    assert.equal("done" in r.next, open.every((s) => s.state === "done"), before);
    if ("done" in r.next) {
      ends += 1;
      assert.ok(input.test_buy && input.test_buy !== "unread" && input.test_buy.delivered && input.terms !== "unread" && input.test_buy.bought_at_ms > input.terms.changed_at_ms);
    } else {
      const { part, action } = r.next;
      const at = r.steps.findIndex((s) => s.part === part);
      assert.equal(r.steps[at].state, action === "do" ? "todo" : "unread");
      assert.ok(r.steps.slice(0, at).every((s) => s.state !== "todo" && (action === "do" || s.state !== "unread")));
      if (action === "read_again") assert.ok(r.steps.every((s) => s.state !== "todo"));
      if (r.steps[0].state !== "done") assert.equal(part, "terms", "nothing else comes before the terms");
    }
  }
  assert.ok(ends > 50, String(ends));
});
