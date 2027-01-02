import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { nextDayActions, shopDayCaps } from "../dist/scored-buyer/day.js";
import { forecastSha256 } from "../dist/scored-buyer/forecast.js";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { stationPlace } from "../dist/scored-buyer/places.js";

const A = "https://shop-a.example/forecast";
const B = "https://shop-b.example/forecast";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (iso) => Date.parse(iso);
const NOW = at("2027-02-01T10:00:00Z");
const TARGET = "2027-02-03";
const sha = (s) => Buffer.from(s).toString("hex").padEnd(64, "0").slice(-64);
const win = (station, date) => localDayWindow(date, stationPlace(station).timeZone);

const config = (o = {}) => ({ role: "weather", shops: [A, B], stations: ["KSEA", "KORD"], price_cap_units: 10, day_budget_units: 100, started_ms: at("2027-01-01T00:00:00Z"), shares: [{ shop: A, pct: 50 }, { shop: B, pct: 50 }], last_review_ms: at("2027-01-01T00:00:00Z"), ...o });
const buyRow = (shop, station, date, o = {}) => {
  const w = win(station, date);
  return { shop, station, local_date: date, at_ms: NOW, state: "delivered", paid_units: 10, receipt_sha256: sha(`${shop}${station}${date}`), read: { value_dc: 100, period_start_ms: w.start_ms, period_end_ms: w.end_ms }, ...o };
};
const open = (shop, station, date, o = {}) => buyRow(shop, station, date, { state: "in_flight", receipt_sha256: null, read: null, ...o });
const history = (purchases = [], forecasts = [], observations = []) => ({ purchases, forecasts, observations });
const run = (h = history(), o = {}, nowMs = NOW) => nextDayActions({ config: config(o), history: h }, { nowMs });
const of = (r, kind) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.actions.filter((a) => a.do === kind);
};
const buys = (...args) => of(run(...args), "buy").map((b) => `${b.shop === A ? "A" : "B"} ${b.station} ${b.local_date} ${b.max_units}`);
/** Both shops bought, and the forecast that was made from them. */
const fixedFor = (station, date, a = 100, b = 100, madeMs = NOW) => {
  const purchases = [buyRow(A, station, date, { at_ms: madeMs }), buyRow(B, station, date, { at_ms: madeMs })];
  purchases[0].read.value_dc = a;
  purchases[1].read.value_dc = b;
  const [fix] = of(nextDayActions({ config: config({ stations: [station] }), history: history(purchases) }, { nowMs: madeMs }), "fix");
  return { purchases, forecast: fix.forecast };
};
const anchored = (forecast, ms) => ({ forecast, anchor: { sha256: forecastSha256(forecast), anchored_at_ms: ms } });
const scored = (value_dc) => ({ status: "scored", value_dc, rows_sha256: sha("r"), rows_count: 24, fetched_at_ms: NOW });

test("buy: both shops for every city, for the UTC date two days ahead", () => {
  const want = ["A KSEA 2027-02-03 10", "B KSEA 2027-02-03 10", "A KORD 2027-02-03 10", "B KORD 2027-02-03 10"];
  assert.deepEqual(buys(), want);
  assert.deepEqual(buys(history(), {}, at("2027-02-01T00:00:00Z")), want);
  assert.deepEqual(buys(history(), {}, at("2027-02-02T00:00:00Z") - 1), want);
  assert.match(buys(history(), {}, at("2027-02-02T00:00:00Z"))[0], /2027-02-04/);
  assert.match(buys(history(), {}, at("2027-02-27T12:00:00Z"))[0], /2027-03-01/);
  assert.deepEqual(buys(history(), { shares: [{ shop: A, pct: 0 }, { shop: B, pct: 100 }] }), want);
});

test("buy: one city day is asked once per shop, whatever came of it", () => {
  for (const o of [{}, { state: "not_delivered", read: null }, { state: "not_paid", paid_units: 0, read: null, receipt_sha256: null }]) {
    assert.deepEqual(buys(history([buyRow(A, "KSEA", TARGET, o), buyRow(B, "KSEA", TARGET, o)])), ["A KORD 2027-02-03 10", "B KORD 2027-02-03 10"]);
  }
});

test("buy: the second shop of a pair is bought when the last run stopped between the two", () => {
  assert.deepEqual(buys(history([buyRow(A, "KSEA", TARGET)]), { stations: ["KSEA"] }), ["B KSEA 2027-02-03 10"]);
});

test("buy: an open payment of today stops every purchase, and one of an earlier day does not", () => {
  for (const state of ["in_flight", "unknown"]) {
    assert.deepEqual(buys(history([open(B, "KBOS", TARGET, { state })])), []);
    assert.equal(buys(history([open(B, "KBOS", "2027-02-02", { state, at_ms: at("2027-01-31T23:59:59Z") })])).length, 4);
  }
});

test("buy: an open payment at a shop that is not one of the two stops nothing", () => {
  assert.equal(buys(history([open("https://shop-c.example/forecast", "KBOS", TARGET)])).length, 4);
});

test("buy: a city that does not fit ends the buying, also when a later city would fit", () => {
  assert.deepEqual(buys(history([buyRow(A, "KORD", TARGET)]), { day_budget_units: 29 }), []);
  assert.deepEqual(buys(history([buyRow(A, "KORD", TARGET)]), { day_budget_units: 40 }), ["A KSEA 2027-02-03 10", "B KSEA 2027-02-03 10", "B KORD 2027-02-03 10"]);
});

test("summary: a city day without a forecast counts as asked", () => {
  const { summary } = run(history([buyRow(A, "KSEA", TARGET), buyRow(B, "KSEA", TARGET), buyRow(A, "KORD", TARGET, { read: null })]));
  assert.deepEqual([summary.asked, summary.fixed], [2, 0]);
});

test("buy: the day budget counts every signed amount of the day, and a city is bought whole or not at all", () => {
  assert.equal(buys(history(), { day_budget_units: 40 }).length, 4);
  assert.deepEqual(buys(history(), { day_budget_units: 39 }), ["A KSEA 2027-02-03 10", "B KSEA 2027-02-03 10"]);
  assert.deepEqual(buys(history(), { day_budget_units: 19 }), []);
  const spent = (state, at_ms = NOW) => history([buyRow(A, "KBOS", "2027-02-02", { state, paid_units: 61, at_ms, read: null })]);
  assert.equal(buys(spent("not_delivered")).length, 2);
  assert.equal(buys(spent("delivered")).length, 2);
  assert.equal(buys(spent("delivered", at("2027-01-31T23:59:59.999Z"))).length, 4);
  assert.equal(buys(spent("delivered", at("2027-02-01T00:00:00Z"))).length, 2);
});

test("fix: both answers for the whole local day make one forecast, before that day starts", () => {
  const w = win("KSEA", TARGET);
  const pair = [buyRow(B, "KSEA", TARGET), buyRow(A, "KSEA", TARGET)];
  const [fix, ...more] = of(run(history(pair)), "fix");
  assert.equal(more.length, 0);
  assert.deepEqual(fix.forecast.question, { kind: "temp_max", station: "KSEA", ...w });
  assert.deepEqual(fix.forecast.picks.map((p) => p.shop), [A, B]);
  assert.equal(fix.forecast.made_at_ms, NOW);
  assert.equal(fix.forecast.role, "weather");
  assert.equal(of(run(history(pair), {}, w.start_ms - 1), "fix").length, 1);
  assert.equal(of(run(history(pair), {}, w.start_ms), "fix").length, 0);
  assert.equal(of(run(history(pair, [{ forecast: fix.forecast, anchor: null }])), "fix").length, 0);
  const without = {
    one: [pair[0]], unread: [pair[0], { ...pair[1], read: null }], start: [pair[0], { ...pair[1], read: { ...pair[1].read, period_start_ms: w.start_ms + HOUR } }],
    end: [pair[0], { ...pair[1], read: { ...pair[1].read, period_end_ms: w.end_ms - HOUR } }], range: [pair[0], { ...pair[1], read: { ...pair[1].read, value_dc: 601 } }],
  };
  for (const [name, p] of Object.entries(without)) assert.equal(of(run(history(p)), "fix").length, 0, name);
});

test("anchor: every forecast without an anchor, until its day starts", () => {
  const { purchases, forecast } = fixedFor("KSEA", TARGET);
  const start = forecast.question.start_ms;
  const h = history(purchases, [{ forecast, anchor: null }]);
  assert.deepEqual(of(run(h, {}, start - 1), "anchor"), [{ do: "anchor", sha256: forecastSha256(forecast) }]);
  assert.equal(of(run(h, {}, start), "anchor").length, 0);
  assert.equal(of(run(history(purchases, [anchored(forecast, NOW)])), "anchor").length, 0);
});

test("observe: from three hours after the day ends until six days after it started, while there is no answer", () => {
  const { purchases, forecast } = fixedFor("KSEA", TARGET);
  const { start_ms, end_ms } = forecast.question;
  const seen = (nowMs, answer) => of(run(history(purchases, [anchored(forecast, NOW)], answer ? [{ station: "KSEA", local_date: TARGET, answer }] : []), {}, nowMs), "observe");
  assert.deepEqual(seen(end_ms + 3 * HOUR), [{ do: "observe", station: "KSEA", local_date: TARGET, from_ms: start_ms, to_ms: end_ms }]);
  assert.equal(seen(end_ms + 3 * HOUR - 1).length, 0);
  assert.equal(seen(start_ms + 6 * DAY).length, 1);
  assert.equal(seen(start_ms + 6 * DAY + 1).length, 0);
  for (const status of ["pending", "incomplete"]) assert.equal(seen(end_ms + 3 * HOUR, { status }).length, 1);
  assert.equal(seen(end_ms + 3 * HOUR, scored(1)).length, 0);
  assert.equal(seen(end_ms + 3 * HOUR, { status: "unscored", reason: "gap" }).length, 0);
  assert.equal(of(run(history(purchases), {}, end_ms + 3 * HOUR), "observe").length, 0, "no forecast, nothing to score");
});

test("observe: a forecast is enough, and only a whole local day is asked for", () => {
  const { purchases, forecast } = fixedFor("KSEA", TARGET);
  const { start_ms, end_ms } = forecast.question;
  const want = [{ do: "observe", station: "KSEA", local_date: TARGET, from_ms: start_ms, to_ms: end_ms }];
  for (const bought of [[], [buyRow(A, "KSEA", "2027-02-04")]]) assert.deepEqual(of(run(history(bought, [anchored(forecast, NOW)]), {}, end_ms + 3 * HOUR), "observe"), want);
  const part = { ...forecast, question: { ...forecast.question, end_ms: end_ms - HOUR }, picks: forecast.picks.map((p) => ({ ...p, period_end_ms: end_ms - HOUR })) };
  const r = run(history(purchases, [anchored(part, NOW)]), {}, end_ms + 3 * HOUR);
  if (r.ok) assert.deepEqual(of(r, "observe"), []);
});

test("the order of the stored rows changes nothing", () => {
  const days = ["KSEA", "KORD"].flatMap((s) => ["2027-02-03", "2027-02-04"].map((d) => fixedFor(s, d)));
  const purchases = days.flatMap((d) => d.purchases);
  const some = days.slice(0, 3).map((d) => ({ forecast: d.forecast, anchor: null }));
  for (const [forecasts, nowMs] of [[[], NOW], [some, NOW], [some, at("2027-02-06T00:00:00Z")]]) {
    const one = run(history(purchases, forecasts), {}, nowMs);
    assert.equal(one.ok, true);
    assert.deepEqual(run(history([...purchases].reverse(), [...forecasts].reverse()), {}, nowMs), one);
  }
});

/** `n` scored city days from 1 January, with the errors `a(i)` and `b(i)`. */
function days(n, a, b, { anchorAt = (start) => start - 1, station = "KSEA" } = {}) {
  const h = history();
  for (let i = 0; i < n; i += 1) {
    const date = new Date(at("2027-01-03T00:00:00Z") + i * DAY).toISOString().slice(0, 10);
    const { purchases, forecast } = fixedFor(station, date, 100 + a(i), 100 - b(i), at(`${date}T00:00:00Z`) - 2 * DAY + HOUR);
    h.purchases.push(...purchases);
    h.forecasts.push(anchored(forecast, anchorAt(forecast.question.start_ms)));
    h.observations.push({ station, local_date: date, answer: scored(100) });
  }
  return h;
}
const LATE = at("2027-02-20T00:00:00Z");
const one = { stations: ["KSEA"] };

test("review: ten points go to the better shop after 14 days, and equal shops change nothing", () => {
  const review = (h, o = {}) => of(run(h, { ...one, ...o }, LATE), "review");
  const bad = (i) => 20 + (i % 3);
  const good = (i) => 5 + (i % 2);
  assert.deepEqual(review(days(13, bad, good)), []);
  assert.deepEqual(review(days(14, bad, good)), [{ do: "review", shares: [{ shop: A, pct: 40 }, { shop: B, pct: 60 }], reason: "moved" }]);
  assert.deepEqual(review(days(14, good, bad), { shares: [{ shop: B, pct: 50 }, { shop: A, pct: 50 }] })[0].shares, [{ shop: B, pct: 40 }, { shop: A, pct: 60 }]);
  assert.equal(review(days(14, good, good))[0].reason, "no_clear_difference");
  assert.deepEqual(review(days(14, bad, good), { last_review_ms: LATE - 7 * DAY + 1 }), []);
  assert.equal(review(days(14, bad, good), { last_review_ms: LATE - 7 * DAY }).length, 1);
});

test("summary: only forecasts anchored before their day count", () => {
  const h = days(14, () => 3, (i) => (i < 7 ? 1 : 2));
  assert.deepEqual(run(h, one, LATE).summary, {
    asked: 14, fixed: 14, before_start: 14, scored: 14, unscored: [], error_by_shop: [{ shop: A, n: 14, mean_dc: 3 }, { shop: B, n: 14, mean_dc: 1.5 }], usable_days: 14, needed_days: 14,
  });
  const late = days(14, () => 30, () => 1, { anchorAt: (start) => start });
  const r = run(late, one, LATE);
  assert.deepEqual(r.summary, { asked: 14, fixed: 14, before_start: 0, scored: 0, unscored: [], error_by_shop: [{ shop: A, n: 0, mean_dc: null }, { shop: B, n: 0, mean_dc: null }], usable_days: 0, needed_days: 14 });
  assert.equal(of(r, "review").length, 0);
  h.observations[0].answer = { status: "unscored", reason: "gap" };
  h.observations[1].answer = { status: "unscored", reason: "gap" };
  h.observations[2].answer = { status: "pending" };
  const s = run(h, one, LATE).summary;
  assert.deepEqual([s.scored, s.unscored, s.usable_days, s.error_by_shop[0].n], [11, [{ reason: "gap", n: 2 }], 11, 11]);
});

test("caps: each share is rounded down, and what is left over goes to nobody", () => {
  const caps = (a, budget_units) => shopDayCaps({ shares: [{ shop: A, pct: a }, { shop: B, pct: 100 - a }], budget_units });
  assert.deepEqual(caps(33, 10), { ok: true, caps: [{ shop: A, units: 3 }, { shop: B, units: 6 }] });
  assert.deepEqual(caps(0, 10).caps.map((c) => c.units), [0, 10]);
  assert.deepEqual(caps(99, Number.MAX_SAFE_INTEGER).caps.map((c) => c.units), [8917127262193581, 90071992547409]);
  for (const bad of [undefined, { shares: [], budget_units: 1 }, { shares: [{ shop: A, pct: 50 }, { shop: A, pct: 50 }], budget_units: 1 }, { shares: [{ shop: A, pct: 50 }, { shop: B, pct: 49 }], budget_units: 1 }, { shares: [{ shop: A, pct: 50 }, { shop: B, pct: 50 }], budget_units: -1 }]) assert.equal(shopDayCaps(bad).ok, false);
});

test("input that cannot be read stops everything, with a named problem and no exception", () => {
  const p = buyRow(A, "KSEA", TARGET);
  const { purchases, forecast } = fixedFor("KSEA", TARGET);
  const f = { forecast, anchor: null };
  const o = { station: "KSEA", local_date: TARGET, answer: scored(1) };
  const conf = {
    role_invalid: [{ role: "Weather" }], shops_invalid: [{ shops: [A, A] }, { shops: [A] }, { shops: [A, "http://shop-b.example/x"] }, { shops: [A, 5] }],
    stations_invalid: [{ stations: [] }, { stations: ["KSEA", "KSEA"] }, { stations: ["KNYC"] }, { stations: ["KSEA", "KORD", "KLAX", "KSFO", "KMIA", "KBOS"] }],
    budget_invalid: [{ price_cap_units: 0 }, { day_budget_units: 1.5 }], time_invalid: [{ started_ms: NOW + 1 }, { started_ms: -1 }, { last_review_ms: "0" }], config_fields: [{ extra: 1 }],
    shares_invalid: [{ shares: [{ shop: A, pct: 60 }, { shop: B, pct: 50 }] }, { shares: [{ shop: A, pct: 100 }] }, { shares: [{ shop: A, pct: 50 }, { shop: "https://shop-c.example/x", pct: 50 }] }],
    review_invalid: [{ last_review_ms: NOW + 1 }],
  };
  for (const [problem, list] of Object.entries(conf)) for (const c of list) assert.deepEqual(run(history(), c), { ok: false, problems: [problem] }, JSON.stringify(c));
  const hist = {
    history_fields: [{ ...history(), extra: 1 }, { purchases: [], forecasts: [] }],
    station_or_date_invalid: [history([{ ...p, station: "KNYC" }]), history([{ ...p, local_date: "2027-02-30" }]), history([{ ...p, local_date: 5 }]), history([], [], [{ ...o, station: "KNYC" }])],
    purchase_invalid: [{ extra: 1 }, { shop: "x" }, { at_ms: NOW + 1 }, { state: "paid" }, { paid_units: -1 }, { paid_units: 0 }, { state: "not_paid", read: null }, { receipt_sha256: "x" }, { receipt_sha256: null }, { state: "not_delivered" }, { read: { value_dc: 1 } }, { read: { ...p.read, value_dc: 1.5 } }].map((c) => history([{ ...p, ...c }])),
    purchase_duplicate: [history([p, { ...p, state: "not_delivered", read: null }])],
    forecast_invalid: [history(purchases, [{ forecast: { ...forecast, v: 2 }, anchor: null }]), history(purchases, [{ forecast }])],
    anchor_invalid: [history(purchases, [{ forecast, anchor: { sha256: sha("x"), anchored_at_ms: 1 } }])],
    forecast_duplicate: [history(purchases, [f, { forecast: { ...forecast, made_at_ms: NOW + 1 }, anchor: null }])],
    observation_invalid: [{ status: "done" }, { status: "unscored", reason: "rain" }, { status: "scored", value_dc: 1 }, { ...scored(1), value_dc: 1.5 }, { status: "pending", extra: 1 }].map((answer) => history([], [], [{ ...o, answer }])),
    observation_duplicate: [history([], [], [o, o])],
  };
  for (const [problem, list] of Object.entries(hist)) for (const h of list) assert.deepEqual(run(h), { ok: false, problems: [problem] }, JSON.stringify(h));
  for (const args of [[undefined, { nowMs: NOW }], [{ config: config(), history: null }, { nowMs: NOW }], [{ config: config(), history: history() }, undefined], [{ config: config(), history: history() }, { nowMs: NaN }]]) assert.equal(nextDayActions(...args).ok, false);
});

/** Thirty days, four runs a day, with shops that fail in every way and a store that is written and read as JSON. */
function simulate(from, seed) {
  let s = seed;
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  let h = history();
  let cfg = config({ stations: ["KSEA", "KORD", "KBOS"], day_budget_units: 65, started_ms: from, last_review_ms: from });
  const truth = (station, date) => 50 + ((Date.parse(date) / DAY) * 7 + station.charCodeAt(1)) % 60;
  const asked = new Set();
  for (let t = from; t < from + 30 * DAY; t += 6 * HOUR) {
    // The record of a UTC day is anchored at 11:15 UTC of the next day.
    for (const f of h.forecasts) {
      const due = Math.floor(f.forecast.made_at_ms / DAY) * DAY + DAY + 11.25 * HOUR;
      if (f.anchor === null && t >= due && rand() < 0.95) f.anchor = { sha256: forecastSha256(f.forecast), anchored_at_ms: due };
    }
    for (const p of h.purchases) if (p.state === "in_flight" && t - p.at_ms >= 6 * HOUR && rand() < 0.8) p.state = "unknown";
    for (let pass = 0; pass < 2; pass += 1) {
      const before = JSON.stringify({ cfg, h });
      const r = nextDayActions({ config: cfg, history: h }, { nowMs: t });
      assert.equal(JSON.stringify({ cfg, h }), before, "input changed");
      assert.equal(r.ok, true, JSON.stringify(r.problems));
      assert.deepEqual(nextDayActions(JSON.parse(before.replace('"cfg"', '"config"').replace('"h"', '"history"')), { nowMs: t }), r);
      const died = rand() < 0.1; // The process dies after the first purchase.
      for (const a of r.actions) {
        if (a.do === "buy") {
          const key = `${a.shop} ${a.station} ${a.local_date}`;
          assert.ok(!asked.has(key), `bought twice: ${key}`);
          asked.add(key);
          const w = win(a.station, a.local_date);
          const roll = rand();
          const row = { shop: a.shop, station: a.station, local_date: a.local_date, at_ms: t, state: "delivered", paid_units: a.max_units, receipt_sha256: sha(key), read: { value_dc: truth(a.station, a.local_date) + (a.shop === A ? 20 + Math.floor(rand() * 9) : Math.floor(rand() * 9)), period_start_ms: w.start_ms, period_end_ms: w.end_ms } };
          if (roll < 0.03) Object.assign(row, { state: "in_flight", receipt_sha256: null, read: null });
          else if (roll < 0.05) Object.assign(row, { state: "not_delivered", read: null });
          else if (roll < 0.07) Object.assign(row, { state: "not_paid", paid_units: 0, receipt_sha256: null, read: null });
          else if (roll < 0.09) row.read = null;
          h.purchases.push(row);
          const day = h.purchases.filter((p) => Math.floor(p.at_ms / DAY) === Math.floor(t / DAY)).reduce((n, p) => n + p.paid_units, 0);
          assert.ok(day <= cfg.day_budget_units, `${day}`);
          if (died) break;
        } else if (a.do === "fix") {
          assert.ok(t < a.forecast.question.start_ms);
          h.forecasts.push({ forecast: a.forecast, anchor: null });
        } else if (a.do === "observe") {
          if (rand() < 0.7) h.observations = [...h.observations.filter((o) => o.station !== a.station || o.local_date !== a.local_date), { station: a.station, local_date: a.local_date, answer: rand() < 0.1 ? { status: "incomplete" } : rand() < 0.1 ? { status: "unscored", reason: "gap" } : scored(truth(a.station, a.local_date)) }];
        } else if (a.do === "review") cfg = { ...cfg, shares: a.shares, last_review_ms: t };
      }
      h = JSON.parse(JSON.stringify(h));
    }
  }
  const r = nextDayActions({ config: cfg, history: h }, { nowMs: from + 30 * DAY });
  const before = h.forecasts.filter((f) => f.anchor && f.anchor.anchored_at_ms < f.forecast.question.start_ms);
  assert.equal(r.summary.before_start, before.length);
  const full = new Map();
  for (const f of before) {
    const q = f.forecast.question;
    const o = h.observations.find((x) => x.station === q.station && win(x.station, x.local_date).start_ms === q.start_ms);
    if (o?.answer.status === "scored") full.set(Math.floor(q.start_ms / DAY), (full.get(Math.floor(q.start_ms / DAY)) ?? 0) + 1);
  }
  assert.equal(r.summary.usable_days, [...full.values()].filter((n) => n === 3).length);
  return { r, cfg, h };
}

test("thirty days: never twice, never over budget, and only whole days compare, also where the clocks change", () => {
  let moved = 0;
  for (const from of ["2027-02-01", "2027-03-01", "2027-10-25"]) {
    for (let seed = 1; seed <= 3; seed += 1) {
      const { r, cfg } = simulate(at(`${from}T00:00:00Z`), seed * 7919);
      assert.ok(r.summary.before_start > 30, `${from} ${seed}: ${JSON.stringify(r.summary)}`);
      const pct = cfg.shares.find((s) => s.shop === A).pct;
      assert.ok(pct <= 50);
      if (pct < 50) moved += 1;
    }
  }
  assert.ok(moved > 1, `${moved}`);
});

test("the days when the clocks change have 23 and 25 hours", () => {
  for (const [date, hours] of [["2027-03-14", 23], ["2027-11-07", 25]]) {
    const { forecast } = fixedFor("KSEA", date, 1, 2, at(`${date}T00:00:00Z`) - 2 * DAY);
    assert.equal(forecast.question.end_ms - forecast.question.start_ms, hours * HOUR);
  }
});
