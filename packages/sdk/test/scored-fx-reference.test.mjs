// The second kind of the scored buyer: the euro reference rates of the European Central Bank. No network, no money.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { safePay } from "../dist/index.js";
import { createMemoryPaymentJournal } from "../dist/safe-pay-journal.js";
import { nextDayActions } from "../dist/scored-buyer/day.js";
import { parseForecast } from "../dist/scored-buyer/forecast.js";
import { scoredHistory } from "../dist/scored-buyer/history-file.js";
import { ecbAnswer, fxReference, isBankDay } from "../dist/scored-buyer/kinds/fx-reference.js";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { forecastPayer } from "../dist/scored-buyer/pay-forecast.js";
import { runScoredDay } from "../dist/scored-buyer/run-day.js";
import { payToOf, world } from "./_safe-pay-harness.mjs";

const A = "https://a.example/rate";
const B = "https://b.example/rate";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (s) => Date.parse(s);
const iso = (ms) => new Date(ms).toISOString();
const window = (date) => fxReference.window("EUR-USD", date);
const xml = (days) => `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><gesmes:subject>Reference rates</gesmes:subject><gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender><Cube>${
  days.map(([date, rates]) => `<Cube time="${date}">${Object.entries(rates).map(([c, r]) => `<Cube currency="${c}" rate="${r}"/>`).join("")}</Cube>`).join("")}</Cube></gesmes:Envelope>\n`;
const RATES = { USD: "1.0845", JPY: "164.25", GBP: "0.83188" };

test("the window is midnight to 16:00 in Frankfurt, in winter and in summer", () => {
  const ends = (date) => Object.values(window(date)).map(iso);
  assert.deepEqual(ends("2027-03-25"), ["2027-03-24T23:00:00.000Z", "2027-03-25T15:00:00.000Z"]);
  assert.deepEqual(ends("2027-03-30"), ["2027-03-29T22:00:00.000Z", "2027-03-30T14:00:00.000Z"]);
  assert.deepEqual(ends("2027-10-29"), ["2027-10-28T22:00:00.000Z", "2027-10-29T14:00:00.000Z"]);
  assert.deepEqual(ends("2027-11-01"), ["2027-10-31T23:00:00.000Z", "2027-11-01T15:00:00.000Z"]);
});

test("weekends and the closing days of the bank have no window, and the next bank day is bought", () => {
  for (const date of ["2027-01-01", "2027-03-26", "2027-03-29", "2028-05-01", "2028-04-14", "2028-04-17", "2028-12-25", "2028-12-26", "2027-02-06", "2027-02-07", "2027-02-30", "x"]) {
    assert.equal(window(date), null, date);
    assert.equal(isBankDay(date), false, date);
  }
  for (const [now, date] of [
    ["2027-02-03T12:00:00Z", "2027-02-04"], // Wednesday
    ["2027-02-05T12:00:00Z", "2027-02-08"], // Friday
    ["2027-02-03T22:59:00Z", "2027-02-04"],
    ["2027-02-03T23:00:00Z", "2027-02-05"], // Thursday has started in Frankfurt
    ["2027-03-25T12:00:00Z", "2027-03-30"], // over Easter
    ["2027-12-24T12:00:00Z", "2027-12-27"],
    ["2027-12-31T12:00:00Z", "2028-01-03"],
  ]) assert.equal(fxReference.target(at(now)), date, now);
});

test("the answer: a published day, a day that is not there yet, and a day that was left out", () => {
  const file = xml([["2027-02-05", RATES], ["2027-02-03", RATES], ["2027-02-02", RATES]]);
  const ask = (over = {}) => ecbAnswer({ xml: file, subject: "EUR-USD", date: "2027-02-03", now_ms: at("2027-02-05T20:00:00Z"), fetched_at_ms: at("2027-02-05T19:00:00Z"), ...over });
  const { rows_sha256, ...rest } = ask();
  assert.match(rows_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(rest, { status: "scored", value_dc: 10_845, rows_count: 1, fetched_at_ms: at("2027-02-05T19:00:00Z") });
  assert.equal(ask({ subject: "EUR-JPY" }).value_dc, 16_425);
  assert.equal(ask({ subject: "EUR-GBP" }).value_dc, 8_319);
  assert.deepEqual(ask({ date: "2027-02-04" }), { status: "unscored", reason: "gap" });
  assert.deepEqual(ask({ date: "2027-02-01" }), { status: "incomplete" }, "before the file starts, nothing is known");
  const later = { now_ms: at("2027-02-09T20:00:00Z"), fetched_at_ms: at("2027-02-09T20:00:00Z") };
  assert.deepEqual(ask({ date: "2027-02-08", ...later }), { status: "pending" });
  // 16:00 and three hours are 18:00 UTC in winter.
  const early = (time) => ask({ now_ms: at(time), fetched_at_ms: at(time) }).status;
  assert.deepEqual([early("2027-02-03T17:59:59Z"), early("2027-02-03T18:00:00Z")], ["pending", "scored"]);
  assert.equal(ask({ fetched_at_ms: at("2027-02-03T17:00:00Z") }).status, "incomplete", "read before the day was out");
});

test("the answer: a file that is cut short or has another form says nothing", () => {
  const file = xml([["2027-02-05", RATES], ["2027-02-03", RATES], ["2027-02-02", RATES]]);
  const ask = (text, subject = "EUR-USD", date = "2027-02-03") => ecbAnswer({ xml: text, subject, date, now_ms: at("2027-02-05T20:00:00Z"), fetched_at_ms: at("2027-02-05T20:00:00Z") });
  const extra = '<Cube time="2027-02-04"><Cube currency="USD" rate="1.0900"/></Cube>';
  assert.equal(ask(file.replace(/></g, ">\n  <")).status, "scored", "the same file on many lines");
  // A day that is not in the bank's list never becomes an answer. Without it, this day is a gap.
  assert.deepEqual(ask(file, "EUR-USD", "2027-02-04"), { status: "unscored", reason: "gap" });
  for (const bad of [
    extra + file, file.replace("<Cube>", `<!--${extra}--><Cube>`), file.replace("<Cube>", `<Cube><!--${extra}-->`), file.replace("</Cube></Cube></gesmes", `</Cube></Cube>${extra}</gesmes`), file + extra, file + file,
    file.replace("</Cube></Cube></gesmes", "</Cube></gesmes"), file.replace('<Cube time="2027-02-03">', `<Cube time="2027-02-04"><Cube time="2027-02-03">`), file.replace("<Cube>", `<Cube><![CDATA[${extra}]]>`),
  ]) assert.deepEqual(ask(bad, "EUR-USD", "2027-02-04"), { status: "incomplete" }, bad.slice(0, 400));
  for (const bad of [
    "", "<html>Not found</html>", null, file.slice(0, file.indexOf('<Cube time="2027-02-03"')), file.slice(0, -20), xml([]), xml([["2027-02-03", {}]]),
    xml([["2027-02-03", RATES], ["2027-02-03", RATES]]), file.replace('currency="GBP"', 'currency="USD"'), xml([["2027-02-03", { ...RATES, USD: "N/A" }]]), xml([["2027-02-03", { ...RATES, USD: "0" }]]),
  ]) assert.deepEqual(ask(bad), { status: "incomplete" }, String(bad).slice(0, 80));
  assert.deepEqual(ask(file, "EUR-CHF"), { status: "incomplete" });
  assert.deepEqual(ask(file, "EUR-USD", "2027-02-06"), { status: "incomplete" });
});

test("a shop's answer counts only for the pair and the day that were asked", () => {
  const body = { base: "EUR", quote: "USD", date: "2027-02-03", rate: 1.08449 };
  const read = (over = {}, subject = "EUR-USD", date = "2027-02-03") => fxReference.read({ body: { ...body, ...over }, subject, date });
  const w = window("2027-02-03");
  assert.deepEqual(read(), { ok: true, value_dc: 10_845, period_start_ms: w.start_ms, period_end_ms: w.end_ms });
  assert.equal(read({ quote: "JPY", rate: 164.25 }, "EUR-JPY").value_dc, 16_425);
  for (const [over, problem, subject, date] of [
    [{ base: "USD", quote: "EUR" }, "pair_mismatch"], [{ base: "USD" }, "pair_mismatch"], [{ quote: "GBP" }, "pair_mismatch"], [{}, "pair_mismatch", "EUR-JPY"],
    [{ date: "2027-02-04" }, "date_mismatch"], [{ date: "2027-02-06" }, "not_a_bank_day", "EUR-USD", "2027-02-06"],
    [{ rate: "1.0845" }, "unsupported_shape"], [{ rate: 0 }, "value_out_of_range"], [{ rate: -1 }, "value_out_of_range"], [{ rate: 1e9 }, "value_out_of_range"], [{ rate: Number.NaN }, "value_out_of_range"],
  ]) assert.deepEqual(read(over, subject, date), { ok: false, problem }, JSON.stringify([over, subject, date]));
  for (const other of [null, [], "1.08", 1.08]) assert.equal(fxReference.read({ body: other, subject: "EUR-USD", date: "2027-02-03" }).ok, false);
});

const forecast = (over = {}, question = {}) => {
  const w = window("2027-02-03");
  return {
    v: 1, role: "fx", question: { kind: "fx_reference", station: "EUR-USD", ...w, ...question }, rule: "abs-error-1", answer_source: "ecb-eurofxref", made_at_ms: w.start_ms - HOUR,
    picks: [A, B].map((shop) => ({ shop, value_dc: 10_845, period_start_ms: w.start_ms, period_end_ms: w.end_ms, receipt_sha256: "a".repeat(64) })), ...over,
  };
};
test("a forecast of one kind never passes with a part of another kind", () => {
  assert.equal(parseForecast(forecast()).ok, true);
  for (const [raw, problem] of [
    [forecast({}, { kind: "temp_max" }), "station_invalid"],
    [forecast({}, { station: "KSEA" }), "station_invalid"],
    [forecast({}, { station: "EUR-CHF" }), "station_invalid"],
    [forecast({}, { kind: "other" }), "question_kind_invalid"],
    [forecast({ answer_source: "nws-observations-1" }), "answer_source_invalid"],
    [forecast({}, { end_ms: window("2027-02-03").start_ms + 24 * HOUR }), "window_hours_invalid"],
  ]) {
    const r = parseForecast(raw);
    assert.equal(r.ok, false);
    assert.ok(r.problems.includes(problem), `${problem}: ${r.problems}`);
  }
});

const config = (over = {}) => ({ role: "fx", shops: [A, B], stations: ["EUR-USD"], price_cap_units: 3000, day_budget_units: 20_000, started_ms: at("2027-02-01T00:00:00Z"), shares: [{ shop: A, pct: 50 }, { shop: B, pct: 50 }], ...over });
const inFolder = (fn) => async () => {
  const root = mkdtempSync(join(tmpdir(), "scored-fx-"));
  try {
    await fn(join(root, "store"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const states = (folder) => scoredHistory({ folder }).read().history.purchases.map((p) => [p.local_date, p.state, p.paid_units, p.read?.value_dc]);

test("with the real safePay: two shops are asked for the next bank day, paid once, and read", inFolder(async (folder) => {
  const body = (rate) => JSON.stringify({ base: "EUR", quote: "USD", date: "2027-02-08", rate });
  const w = world({ [A]: { verdict: "ALLOW", amount: "3000", payTo: payToOf(0), body: body(1.0845) }, [B]: { verdict: "ALLOW", amount: "3000", payTo: payToOf(1), body: body(1.09) } });
  const urls = [];
  const payer = forecastPayer({
    safePay: (url, init, options) => (urls.push(url), safePay(url, init, options)), options: { account: w.signer, fetch: w.fetchImpl },
    journal: createMemoryPaymentJournal(), readPayment: async () => null, role: "fx", shapes: { [A]: "fx_rate", [B]: "fx_rate" },
  });
  const now = at("2027-02-05T12:00:00Z");
  const run = (ms) => runScoredDay({ config: config(), store: scoredHistory({ folder }), nowMs: () => ms, deps: { ...payer, anchor: async () => null, observe: async () => assert.fail("nothing is out yet") } });
  const first = await run(now);
  assert.deepEqual([first.ok, first.stopped, first.did.map((d) => `${d.do} ${d.result}`)], [true, null, ["buy delivered", "buy delivered", "fix done", "anchor waiting"]]);
  assert.deepEqual(states(folder), [["2027-02-08", "delivered", 3000, 10_845], ["2027-02-08", "delivered", 3000, 10_900]]);
  assert.deepEqual(urls, [A, B].map((shop) => `${shop}?base=EUR&quote=USD&date=2027-02-08`));
  // Saturday, Sunday and the rest of Friday ask for the same Monday.
  for (const h of [1, 24, 48]) assert.equal((await run(now + h * HOUR)).ok, true);
  assert.equal(w.seen.eip3009.length, 2);
}));

/** A bank that publishes until `nowMs`, and two shops: A is 3 to 7 steps off, and B is 20 to 24. */
const rateOf = (date) => 10_800 + (Math.floor(at(date) / DAY) * 37) % 90;
const fileAt = (nowMs) => {
  const days = [];
  for (let ms = at("2027-02-01"); ms < nowMs; ms += DAY) {
    const date = iso(ms).slice(0, 10);
    if (isBankDay(date) && window(date).end_ms <= nowMs) days.unshift([date, { USD: (rateOf(date) / 10_000).toFixed(4) }]);
  }
  return xml(days);
};
test("30 bank days: one payment for each shop and day, and the closer shop gets a larger share", inFolder(async (folder) => {
  const paid = [];
  let lost = false;
  let t = at("2027-02-01T12:00:00Z");
  const answerOf = ({ shop, station, local_date, max_units }) => {
    const n = Math.floor(at(local_date) / DAY) % 5;
    const body = { base: "EUR", quote: "USD", date: local_date, rate: (rateOf(local_date) + (shop === A ? 3 + n : -(20 + n))) / 10_000 };
    const { ok, problem, ...read } = fxReference.read({ body, subject: station, date: local_date });
    assert.equal(ok, true, problem);
    return { state: "delivered", paid_units: max_units, receipt_sha256: "c".repeat(64), read };
  };
  const deps = {
    pay: async (p) => {
      paid.push(`${p.shop} ${p.local_date}`);
      // The process stops once after the money is gone: the answer is found on the next run, without paying again.
      if (paid.length === 21) throw new Error("stopped");
      return answerOf(p);
    },
    settle: async (p) => (lost = true, answerOf({ ...p, max_units: p.paid_units })),
    anchor: async (sha256) => ({ sha256, anchored_at_ms: t }),
    observe: async ({ station, local_date }) => ecbAnswer({ xml: fileAt(t), subject: station, date: local_date, now_ms: t, fetched_at_ms: t }),
  };
  let last;
  // Every calendar day, twice, with a store that is opened again each time.
  for (; t < at("2027-03-17T00:00:00Z"); t += 12 * HOUR) {
    last = await runScoredDay({ config: config(), store: scoredHistory({ folder }), deps, nowMs: () => t });
    assert.equal(last.ok, true, JSON.stringify(last));
  }
  assert.equal(lost, true);
  const { history, reviews } = scoredHistory({ folder }).read();
  assert.equal(new Set(paid).size, paid.length, "a shop was paid twice for one day");
  assert.equal(paid.length, history.purchases.length);
  const days = [...new Set(history.purchases.map((p) => p.local_date))];
  assert.equal(days.length, 32);
  assert.ok(days.every(isBankDay));
  assert.ok(history.purchases.every((p) => p.state === "delivered"));
  assert.ok(last.summary.scored >= 30, JSON.stringify(last.summary));
  assert.deepEqual(last.summary.error_by_shop.map((e) => [e.shop, e.mean_dc > 4 && e.mean_dc < 6, e.mean_dc > 21 && e.mean_dc < 23]), [[A, true, false], [B, false, true]]);
  const shares = reviews.at(-1).shares;
  assert.ok(reviews.length >= 2);
  assert.ok(shares.find((s) => s.shop === A).pct >= 70, JSON.stringify(shares));
}));

test("settings of one kind in the folder of another stop before anything is paid", inFolder(async (folder) => {
  const calls = [];
  const deps = { pay: async (p) => (calls.push("pay"), { state: "not_paid", paid_units: 0, receipt_sha256: null, read: null }), settle: async () => (calls.push("settle"), { state: "not_paid", paid_units: 0, receipt_sha256: null, read: null }), anchor: async () => null, observe: async () => ({ status: "pending" }) };
  const run = (stations, ms = at("2027-02-03T12:00:00Z")) => runScoredDay({ config: config({ stations }), store: scoredHistory({ folder }), deps, nowMs: () => ms });
  assert.deepEqual(await run(["KSEA", "EUR-USD"]), { ok: false, did: [], problems: ["stations_of_two_kinds"] });
  assert.equal((await run(["KSEA"])).ok, true);
  assert.deepEqual(calls.splice(0), ["pay", "pay"]);
  // A forecast or a result alone is enough to tell.
  const plan = (history) => nextDayActions({ config: { ...config(), last_review_ms: config().started_ms }, history: { purchases: [], forecasts: [], observations: [], ...history } }, { nowMs: at("2027-02-03T12:00:00Z") });
  assert.equal(plan({}).ok, true);
  const day = localDayWindow("2027-02-04", "America/Los_Angeles");
  const weather = forecast({ answer_source: "nws-observations-1", made_at_ms: at("2027-02-02T12:00:00Z"), picks: forecast().picks.map((p) => ({ ...p, value_dc: 90, period_start_ms: day.start_ms, period_end_ms: day.end_ms })) }, { kind: "temp_max", station: "KSEA", ...day });
  assert.deepEqual(parseForecast(weather).problems, undefined);
  for (const history of [{ forecasts: [{ forecast: weather, anchor: null }] }, { observations: [{ station: "KSEA", local_date: "2027-02-01", answer: { status: "pending" } }] }]) assert.deepEqual(plan(history).problems, ["history_of_another_kind"]);
  const next = at("2027-02-04T12:00:00Z");
  assert.deepEqual(await run(["EUR-USD"], next), { ok: false, did: [], problems: ["history_of_another_kind"] });
  assert.deepEqual(calls, []);
  assert.equal((await run(["KSEA"], next)).ok, true);
}));
