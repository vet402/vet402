import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goalSheet } from "../dist/one-approval/goal-sheet.js";
import { deliveryFromAnswer } from "../dist/one-approval/delivery-answer.js";
import { termsId, validateTerms } from "../dist/one-approval/terms.js";
import { BASE_SEPOLIA_CHAIN_ID, BASE_SEPOLIA_USDC } from "../dist/one-approval/constants.js";

const NOW = Date.parse("2027-01-02T12:00:00.000Z");
const OWNER = `0x${"a".repeat(40)}`;
const SPENDER = `0x${"b".repeat(40)}`;
const TERMS = validateTerms({ owner: OWNER, spender: SPENDER, chain_id: BASE_SEPOLIA_CHAIN_ID, token: BASE_SEPOLIA_USDC, total_units: "90000", expires_at_ms: NOW + 86_400_000, purpose: "sheet" }, NOW).terms;
const hex = (n, size) => `0x${n.toString(16).padStart(size, "0")}`;
const ANSWER = { sha256: "c".repeat(64), bytes: 3 };

/** One shop per entry. `chain` says what its three transactions moved, and a missing one is unknown. */
function world(shops) {
  const jobs = new Map();
  const hints = new Map();
  const moves = new Map();
  const attempts = shops.map((s, i) => {
    const row = { candidate_id: `c${i}`, url: `https://shop-${i}.example/x`, pay_to: hex(i + 1, 40), price_units: "10000", refundable: false, job_id: `job-${i}` };
    const tx = (part) => hex(i * 10 + part, 64);
    const on = (phase, part) => ({ phase, tx: phase === "none" ? null : tx(part) });
    if (s.pull !== undefined) {
      jobs.set(row.job_id, {
        v: 1, rev: 1, terms_id: termsId(TERMS), job: { id: row.job_id, units: 10_000n, pay_to: row.pay_to, url: row.url },
        pull: { ...on(s.pull, 1), units: null }, pay: { phase: s.pay ?? "none", ref: s.pay === "settled" ? tx(2) : null }, returned: on(s.back ?? "none", 3),
      });
    }
    if (s.hint !== undefined) hints.set(row.job_id, { state: s.hint });
    const way = [[OWNER, SPENDER], [SPENDER, row.pay_to], [SPENDER, OWNER]];
    (s.chain ?? []).forEach((units, n) => { if (units !== undefined) moves.set([tx(n + 1), ...way[n]].join().toLowerCase(), units); });
    return row;
  });
  const record = { v: 1, rev: 1, terms_id: termsId(TERMS), goal: { id: "g", total_units: "90000" }, attempts, finished: null };
  return {
    goalId: "g", terms: TERMS,
    goalStore: { read: async () => structuredClone(record) },
    jobStore: { read: async (id) => structuredClone(jobs.get(id) ?? null) },
    delivery: { read: async (id) => hints.get(id) ?? null, readAnswer: async (id) => (hints.has(id) ? ANSWER : null) },
    chain: { movedUnits: async (tx, { token, from, to }) => (token === TERMS.token ? moves.get([tx, from, to].join().toLowerCase()) : undefined) ?? "unknown" },
    record, jobs,
  };
}
const P = 10_000n;
const PAID = { pull: "confirmed", pay: "settled", chain: [P, P] };

for (const [what, shop, status, units, totals] of [
  ["no job yet", {}, "in_progress", ["0", "0", "0"], ["0", "0", "0", "90000"]],
  ["a pull that was sent", { pull: "sent" }, "in_progress", [null, "0", "0"], ["0", "0", null, null]],
  ["a pull that failed", { pull: "failed" }, "not_paid", ["0", "0", "0"], ["0", "0", "0", "90000"]],
  ["money that is waiting for the shop", { pull: "confirmed", chain: [P] }, "in_progress", ["10000", "0", "0"], ["0", "0", "10000", "80000"]],
  ["a refusal that went back", { pull: "confirmed", pay: "rejected_before_send", back: "confirmed", chain: [P, undefined, P] }, "not_paid", ["10000", "0", "10000"], ["0", "10000", "0", "90000"]],
  ["a return that was sent", { pull: "confirmed", pay: "rejected_before_send", back: "sent", chain: [P] }, "in_progress", ["10000", "0", null], ["0", null, null, null]],
  ["a delivery", { ...PAID, hint: "delivered" }, "paid_delivered", ["10000", "10000", "0"], ["10000", "0", "0", "80000"]],
  ["no delivery", { ...PAID, hint: "not_delivered" }, "paid_not_delivered", ["10000", "10000", "0"], ["10000", "0", "0", "80000"]],
  ["an unclear delivery", { ...PAID, hint: "unknown" }, "paid_delivery_unknown", ["10000", "10000", "0"], ["10000", "0", "0", "80000"]],
  ["a delivery nobody wrote down", PAID, "paid_delivery_unknown", ["10000", "10000", "0"], ["10000", "0", "0", "80000"]],
  ["a payment the chain does not show yet", { ...PAID, hint: "delivered", chain: [P] }, "paid_delivered", ["10000", null, "0"], [null, "0", null, "80000"]],
  ["a payment with no answer", { pull: "confirmed", pay: "unknown", chain: [P] }, "payment_unknown", ["10000", null, "0"], [null, "0", null, "80000"]],
]) {
  test(`${what}: ${status}`, async () => {
    const out = await goalSheet(world([shop]));
    assert.equal(out.ok, true);
    const [row] = out.sheet.tried;
    const t = out.sheet.totals;
    assert.deepEqual([row.status, row.pulled_units, row.paid_units, row.returned_units], [status, ...units]);
    assert.deepEqual([t.paid_to_shops_units, t.returned_to_owner_units, t.held_by_agent_units, t.left_units], totals);
    assert.deepEqual(row.answer, shop.hint === undefined ? null : ANSWER);
  });
}

test("rows keep the order of the goal, with their transactions, and amounts add up over them", async () => {
  const shops = [{ pull: "confirmed", pay: "rejected_before_send", back: "confirmed", chain: [P, undefined, P] }, { ...PAID, hint: "not_delivered" }, { ...PAID, hint: "delivered", chain: [P, 7_000n] }];
  const { sheet } = await goalSheet(world(shops));
  assert.deepEqual(sheet.tried.map((r) => [r.url, r.pull_tx, r.pay_tx, r.return_tx]), [0, 1, 2].map((i) => [`https://shop-${i}.example/x`, hex(i * 10 + 1, 64), i ? hex(i * 10 + 2, 64) : null, i ? null : hex(3, 64)]));
  assert.deepEqual(sheet.totals, { approved_units: "90000", paid_to_shops_units: "17000", returned_to_owner_units: "10000", held_by_agent_units: "3000", left_units: "70000" });
});

test("what cannot be read, or belongs to something else, gives a reason and no sheet", async () => {
  const broken = async () => { throw new Error("disk"); };
  const w = () => world([{ ...PAID, hint: "delivered" }]);
  const of = async (over) => (await goalSheet({ ...w(), ...over })).reason;
  assert.equal(await of({ goalStore: { read: broken } }), "goal_unreadable");
  assert.equal(await of({ goalStore: { read: async () => null } }), "goal_not_found");
  assert.equal(await of({ goalId: "another" }), "goal_not_found");
  assert.equal(await of({ terms: { ...TERMS, purpose: "other" } }), "terms_changed");
  assert.equal(await of({ jobStore: { read: broken } }), "job_unreadable");
  const job = w().jobs.get("job-0");
  for (const change of [{ terms_id: "x" }, { job: { ...job.job, pay_to: OWNER } }, { job: { ...job.job, url: "https://other.example/" } }, { job: { ...job.job, id: "x" } }]) {
    assert.equal(await of({ jobStore: { read: async () => ({ ...job, ...change }) } }), "job_changed");
  }
  assert.equal(await of({ delivery: { ...w().delivery, read: broken } }), "delivery_unreadable");
  assert.equal(await of({ delivery: { ...w().delivery, readAnswer: broken } }), "delivery_unreadable");
  const { sheet } = await goalSheet({ ...w(), chain: { movedUnits: broken } });
  assert.deepEqual([sheet.tried[0].paid_units, sheet.totals.left_units], [null, null]);
});

test("the kept answer gives its digest and size", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "goal-sheet-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const delivery = deliveryFromAnswer({ folder: dir });
  assert.equal(await delivery.readAnswer("j"), null);
  await delivery.onAnswer({ id: "j", units: 1n, pay_to: OWNER, url: "https://shop.example/" }, new Response("abc"));
  assert.deepEqual(await delivery.readAnswer("j"), { sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", bytes: 3 });
});
