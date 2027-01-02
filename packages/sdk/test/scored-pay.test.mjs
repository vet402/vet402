// The payer of the scored buyer, with the real safePay against fake shops and a fake vet402. No network, no money.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFilePaymentJournal, safePay } from "../dist/index.js";
import { createMemoryPaymentJournal } from "../dist/safe-pay-journal.js";
import { scoredHistory } from "../dist/scored-buyer/history-file.js";
import { forecastOutcome, forecastPayer } from "../dist/scored-buyer/pay-forecast.js";
import { runScoredDay } from "../dist/scored-buyer/run-day.js";
import { payToOf, prng, world } from "./_safe-pay-harness.mjs";

const A = "https://a.example/forecast";
const B = "https://b.example/forecast";
const AT = { station: "KSEA", local_date: "2027-02-03" };
const DAY = 86_400_000;
const START = Date.parse("2027-02-01T00:00:00Z");
const bodyFor = (date) => JSON.stringify({
  data: { place: { latitude: 47.44, longitude: -122.31, timezone: "America/Los_Angeles" }, units: { temperature: "°C" }, daily: [{ date, temperature_max: 12.5 }] },
});
const shop = (i, over = {}) => ({ verdict: "ALLOW", amount: "3000", payTo: payToOf(i), body: bodyFor(AT.local_date), ...over });

function setup({ a = {}, pay = safePay, readPayment = async () => null, journal = createMemoryPaymentJournal(), role = "weather" } = {}) {
  const w = world({ [A]: shop(0, a), [B]: shop(1) });
  const calls = [];
  const payer = forecastPayer({
    safePay: (url, init, options) => (calls.push({ url, init, options }), pay(url, init, options)),
    options: { account: w.signer, fetch: w.fetchImpl }, journal, readPayment, role, shapes: { [A]: "data_daily", [B]: "data_daily" },
  });
  return { ...payer, w, calls, journal, buy: (over = {}) => payer.pay({ shop: A, ...AT, max_units: 3000, ...over }) };
}
const open = (over = {}) => ({ shop: A, ...AT, at_ms: START, state: "in_flight", paid_units: 3000, receipt_sha256: null, read: null, ...over });
const brief = (o) => [o.state, o.paid_units, o.receipt_sha256 !== null, o.read === null ? null : o.read.value_dc];

test("pay: a delivered forecast is paid once and read", async () => {
  const s = setup();
  const out = await s.buy();
  assert.deepEqual(brief(out), ["delivered", 3000, true, 125]);
  assert.match(out.receipt_sha256, /^[0-9a-f]{64}$/);
  assert.equal(s.w.seen.eip3009.length, 1);
  assert.equal(s.calls.length, 1);
  const url = new URL(s.calls[0].url);
  assert.equal(url.origin + url.pathname, A);
  assert.deepEqual([...url.searchParams.keys()].sort(), ["days", "hours", "lat", "lon", "units"]);
  assert.equal(s.calls[0].init.method, "GET");
  const { fallback, maxAttempts, allowRepeatPayment, maxUsd } = s.calls[0].options;
  assert.deepEqual([fallback, maxAttempts, allowRepeatPayment, maxUsd], ["off", 1, false, 0.003]);
});

test("pay: what each way a shop can answer means", async () => {
  for (const [a, want] of [
    [{ paid: "empty" }, ["not_delivered", 3000, true, null]],
    [{ paid: "wrongType" }, ["not_delivered", 3000, true, null]],
    [{ paid: "truncated" }, ["delivered", 3000, true, null]],
    [{ body: '{"answer":42}' }, ["delivered", 3000, true, null]],
    [{ body: bodyFor("2027-02-04") }, ["delivered", 3000, true, null]],
    [{ paid: "fail500" }, ["unknown", 0, false, null]],
    [{ paid: "noTx" }, ["unknown", 0, false, null]],
    [{ down: 503 }, ["not_paid", 0, false, null]],
    [{ down: "unreachable" }, ["not_paid", 0, false, null]],
    [{ free: true }, ["not_paid", 0, false, null]],
    [{ verdict: "BLOCK" }, ["not_paid", 0, false, null]],
    [{ verdict: "DEGRADED" }, ["not_paid", 0, false, null]],
    [{ amount: "3001" }, ["not_paid", 0, false, null]],
  ]) assert.deepEqual(brief(await setup({ a }).buy()), want, JSON.stringify(a));
});

test("pay: another shop is never paid in its place", async () => {
  const s = setup({ a: { verdict: "BLOCK", hash: "f".repeat(64), alternatives: [{ url: B, hash: "f".repeat(64) }] } });
  assert.equal((await s.buy()).state, "not_paid");
  assert.equal(s.w.seen.eip3009.length, 0);
});

test("pay: the same shop, station and date is not paid twice, and another role, shop or date is another purchase", async () => {
  const s = setup();
  await s.buy();
  assert.equal((await s.buy()).state, "unknown");
  assert.equal(s.w.seen.eip3009.length, 1);
  await s.buy({ shop: B });
  await s.buy({ local_date: "2027-02-04" });
  await s.buy({ station: "KORD" });
  const other = setup({ role: "other" });
  await other.buy();
  assert.equal(new Set([...s.calls, ...other.calls].map((c) => c.options.idempotencyKey)).size, 5);
});

test("pay: a shop without a known shape and a shape without a request are refused before anything is signed", async () => {
  await assert.rejects(setup().buy({ shop: "https://c.example/x" }), /forecast_request_unknown/);
  assert.throws(() => forecastPayer({ shapes: { [A]: "open_meteo_daily" } }), /forecast_shape_unsupported/);
  for (const other of ["https://a.example:443/forecast", "https://A.example/forecast", "https://a.example/x/../forecast", "https://user:secret@a.example/forecast", `${A}?city=x`, `${A}?`, `${A}#x`, ` ${A}`, "a.example/forecast", "data:x"]) {
    assert.throws(() => forecastPayer({ shapes: { [A]: "data_daily", [other]: "data_daily" } }), { message: "forecast_shop_invalid" }, other);
  }
  for (const local_date of ["2027-2-3", "2027-02-03 ", "2027-02-03\n", ""]) await assert.rejects(setup().buy({ local_date }), /forecast_date_invalid/);
});

test("forecastOutcome: a result that says too little is unknown", async () => {
  const s = setup();
  let paid;
  await forecastPayer({ safePay: async (...x) => (paid = await safePay(...x)), options: { account: s.w.signer, fetch: s.w.fetchImpl }, journal: s.journal, readPayment: async () => null, role: "r", shapes: { [A]: "data_daily" } })
    .pay({ shop: A, ...AT, max_units: 3000 });
  const as = async (over) => (await forecastOutcome({ ...paid, ...over }, AT)).state;
  assert.equal(await as({}), "delivered");
  assert.equal(await as({ paymentState: "may_have_paid" }), "unknown");
  assert.equal(await as({ paymentState: "not_paid" }), "unknown", "signed, so it may still arrive");
  assert.equal(await as({ paymentState: "not_paid", receipt: null }), "unknown");
  assert.equal(await as({ paymentState: "not_paid", attempts: [] }), "unknown");
  assert.equal(await as({ paymentState: "not_paid", attempts: [], receipt: null }), "not_paid");
  assert.equal(await as({ receipt: null }), "unknown");
  for (const amount of ["0", "-1", "1.5", "", "99999999999999999999"]) assert.equal(await as({ receipt: { ...paid.receipt, message: { ...paid.receipt.message, amount } } }), "unknown", amount);
  assert.equal(await as({ status: "authorization_pending" }), "unknown");
  assert.equal(await as({ status: "authorization_pending", paymentState: "not_paid", attempts: [], receipt: null }), "unknown");
  assert.equal(await as({ status: "already_paid", previousPayment: null }), "unknown");
  assert.equal(await as({ status: "already_paid", paymentState: "may_have_paid", previousPayment: { amount: "3000" } }), "unknown");
  const earlier = { status: "already_paid", receipt: null, response: null, previousPayment: { amount: "3000" } };
  assert.deepEqual(brief(await forecastOutcome({ ...paid, ...earlier }, AT)), ["not_delivered", 3000, false, null]);
  assert.equal(await as({ delivery: null }), "not_delivered");
  assert.equal(await as({ response: null }), "not_delivered");
});

test("settle: reads the journal and the chain, and never pays", async () => {
  let chain = null;
  const asked = [];
  const s = setup({ a: { paid: "fail500" }, readPayment: async (r) => (asked.push(r.nonce), chain) });
  assert.equal((await s.settle(open())).state, "unknown", "no record");
  assert.deepEqual(asked, []);
  await s.buy();
  const record = await s.journal.get(s.calls[0].options.idempotencyKey);
  const end = Number(record.validBefore);
  const to = record.payTo.toUpperCase().replace("0X", "0x");
  for (const [answer, want] of [
    [null, "unknown"],
    [{ found: false, final_block_sec: end + 299 }, "unknown"],
    [{ found: false, final_block_sec: Number.NaN }, "unknown"],
    [{ found: false, final_block_sec: end + 300 }, "not_paid"],
    [{ found: false, final_block_sec: (end + 300) * 1000 }, "unknown"],
    [{ found: false, final_block_sec: Infinity }, "unknown"],
    [{ found: true, to, amount: "3000" }, "not_delivered"],
    [{ found: true, to, amount: "2999" }, "unknown"],
    [{ found: true, to: payToOf(7), amount: "3000" }, "unknown"],
  ]) {
    chain = answer;
    const out = await s.settle(open());
    assert.deepEqual(brief(out), [want, want === "not_delivered" ? 3000 : 0, false, null], JSON.stringify(answer));
  }
  assert.ok(asked.length === 9 && asked.every((n) => n === record.nonce));
  assert.equal((await s.settle(open({ local_date: "2027-02-04" }))).state, "unknown");
  assert.equal(s.calls.length, 1);
  assert.equal(s.w.seen.eip3009.length, 1);

  const only = (over) => setup({ journal: { get: () => ({ ...record, ...over }) }, readPayment: async () => ({ found: false, final_block_sec: end + 300 }) }).settle(open());
  assert.equal((await only({})).state, "not_paid");
  assert.equal((await only({ resource: B })).state, "unknown");
  assert.equal((await only({ validBefore: "" })).state, "unknown");
  assert.equal((await only({ state: "unsigned", validBefore: "99999999999" })).state, "not_paid");
});

test("30 days with the stored history: one signature at most for a shop, a station and a date", async () => {
  const root = mkdtempSync(join(tmpdir(), "scored-pay-"));
  try {
    const rand = prng(20270102);
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const moved = new Map();
    let now = START;
    const sellers = {};
    for (const [i, url] of [A, B].entries()) {
      sellers[url] = {
        ...shop(i),
        get body() { return bodyFor(new Date(now + 2 * DAY).toISOString().slice(0, 10)); },
        get paid() { return pick(["ok", "ok", "ok", "ok", "ok", "ok", "empty", "fail500", "noTx"]); },
      };
    }
    const w = world(sellers);
    const signed = new Map();
    const journal = createFilePaymentJournal(join(root, "journal"));
    const payer = forecastPayer({
      safePay: async (url, init, options) => {
        if (rand() < 0.05) throw new Error("stopped before");
        const before = w.seen.eip3009.length;
        const out = await safePay(url, init, options);
        signed.set(options.idempotencyKey, (signed.get(options.idempotencyKey) ?? 0) + w.seen.eip3009.length - before);
        if (rand() < 0.05) throw new Error("stopped after");
        return out;
      },
      options: { account: w.signer, fetch: w.fetchImpl }, journal, role: "weather", shapes: { [A]: "data_daily", [B]: "data_daily" },
      readPayment: async (r) => {
        if (!moved.has(r.nonce)) moved.set(r.nonce, rand() < 0.5);
        if (rand() < 0.3) return null;
        return moved.get(r.nonce) ? { found: true, to: r.payTo, amount: r.amount } : { found: false, final_block_sec: Math.floor(now / 1000) };
      },
    });
    const store = scoredHistory({ folder: join(root, "history") });
    for (let t = START + 3_600_000; t < START + 30 * DAY; t += DAY / 4) {
      now = t;
      const r = await runScoredDay({
        config: { role: "weather", shops: [A, B], stations: ["KSEA"], price_cap_units: 3000, day_budget_units: 6000, started_ms: START, shares: [{ shop: A, pct: 50 }, { shop: B, pct: 50 }] },
        store, deps: { ...payer, anchor: async () => null, observe: async () => { throw new Error("not yet"); } }, nowMs: () => now,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    const { purchases } = store.read().history;
    assert.ok(purchases.length >= 50, `${purchases.length}`);
    for (const state of ["delivered", "not_delivered", "not_paid"]) assert.ok(purchases.some((p) => p.state === state), state);
    assert.ok([...signed.values()].every((n) => n <= 1));
    assert.ok(purchases.filter((p) => p.read !== null).every((p) => p.read.value_dc === 125 && p.paid_units === 3000));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
