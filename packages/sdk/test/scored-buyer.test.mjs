import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { jcsSha256Hex } from "../dist/role-decision.js";
import { answerOf } from "../dist/scored-buyer/answer.js";
import {
  celsiusToDc,
  fahrenheitToDc,
  forecastSha256,
  parseForecast,
  proofOf,
} from "../dist/scored-buyer/forecast.js";
import { nwsObservations } from "../dist/scored-buyer/observations.js";
import { pairedDays } from "../dist/scored-buyer/paired.js";
import { scoreForecast } from "../dist/scored-buyer/score.js";
import { nextShares } from "../dist/scored-buyer/shares.js";

const H = 3_600_000;
const SHOP_A = "https://alpha.example/svc";
const SHOP_B = "https://beta.example/svc";
const RECEIPT_A = "a".repeat(64);
const RECEIPT_B = "b".repeat(64);

function baseQuestion(over = {}) {
  const start_ms = 1_704_067_200_000;
  const end_ms = start_ms + 24 * H;
  return {
    kind: "temp_max",
    station: "KORD",
    start_ms,
    end_ms,
    ...over,
  };
}

function baseForecast(over = {}) {
  const question = baseQuestion(over.question ?? {});
  const start_ms = question.start_ms;
  const end_ms = question.end_ms;
  return {
    v: 1,
    role: "wx-buyer",
    question,
    picks: [
      {
        shop: SHOP_A,
        value_dc: 100,
        period_start_ms: start_ms,
        period_end_ms: end_ms,
        receipt_sha256: RECEIPT_A,
      },
      {
        shop: SHOP_B,
        value_dc: 110,
        period_start_ms: start_ms,
        period_end_ms: end_ms,
        receipt_sha256: RECEIPT_B,
      },
    ],
    rule: "abs-error-1",
    answer_source: "nws-observations-1",
    made_at_ms: start_ms - H,
    ...over,
  };
}

function hourlyRows(start_ms, end_ms, value_dc) {
  const rows = [];
  for (let t = start_ms; t < end_ms; t += H) {
    rows.push({ t_ms: t, value_dc });
  }
  return rows;
}

test("T1 parseForecast: valid shape ok", () => {
  const r = parseForecast(baseForecast());
  assert.equal(r.ok, true);
});

test("T1 parseForecast: unknown top-level field fails", () => {
  const r = parseForecast({ ...baseForecast(), extra: 1 });
  assert.equal(r.ok, false);
});

test("T1 parseForecast: -0 value_dc fails", () => {
  const b = baseForecast();
  b.picks[0].value_dc = -0;
  const r = parseForecast(b);
  assert.equal(r.ok, false);
});

test("T1 parseForecast: decimal made_at_ms fails", () => {
  const r = parseForecast(baseForecast({ made_at_ms: baseQuestion().start_ms - 0.5 }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: NaN start_ms fails", () => {
  const q = baseQuestion({ start_ms: Number.NaN });
  const r = parseForecast(baseForecast({ question: q }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: 5 hour window fails", () => {
  const start_ms = baseQuestion().start_ms;
  const r = parseForecast(
    baseForecast({ question: baseQuestion({ start_ms, end_ms: start_ms + 5 * H }) }),
  );
  assert.equal(r.ok, false);
});

test("T1 parseForecast: 25 hour window ok", () => {
  const start_ms = baseQuestion().start_ms;
  const r = parseForecast(
    baseForecast({ question: baseQuestion({ start_ms, end_ms: start_ms + 25 * H }) }),
  );
  assert.equal(r.ok, true);
});

test("T1 parseForecast: 26 hour window fails", () => {
  const start_ms = baseQuestion().start_ms;
  const r = parseForecast(
    baseForecast({ question: baseQuestion({ start_ms, end_ms: start_ms + 26 * H }) }),
  );
  assert.equal(r.ok, false);
});

test("T1 parseForecast: non-hour-aligned start fails", () => {
  const start_ms = baseQuestion().start_ms + 1;
  const r = parseForecast(
    baseForecast({ question: baseQuestion({ start_ms, end_ms: start_ms + 24 * H }) }),
  );
  assert.equal(r.ok, false);
});

test("T1 parseForecast: made_at more than 72h before start fails", () => {
  const start_ms = baseQuestion().start_ms;
  const r = parseForecast(baseForecast({ made_at_ms: start_ms - 72 * H - 1 }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: made_at equal start fails", () => {
  const start_ms = baseQuestion().start_ms;
  const r = parseForecast(baseForecast({ made_at_ms: start_ms }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: zero picks fails", () => {
  const r = parseForecast(baseForecast({ picks: [] }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: nine picks fails", () => {
  const start_ms = baseQuestion().start_ms;
  const end_ms = baseQuestion().end_ms;
  const picks = [];
  for (let i = 0; i < 9; i += 1) {
    picks.push({
      shop: `https://shop${i}.example/s`,
      value_dc: 10,
      period_start_ms: start_ms,
      period_end_ms: end_ms,
      receipt_sha256: "c".repeat(64),
    });
  }
  picks.sort((a, b) => (a.shop < b.shop ? -1 : 1));
  const r = parseForecast(baseForecast({ picks }));
  assert.equal(r.ok, false);
});

test("T1 parseForecast: duplicate shop fails", () => {
  const b = baseForecast();
  b.picks[1].shop = SHOP_A;
  const r = parseForecast(b);
  assert.equal(r.ok, false);
});

test("T1 parseForecast: picks out of code-point order fails", () => {
  const b = baseForecast();
  b.picks = [b.picks[1], b.picks[0]];
  const r = parseForecast(b);
  assert.equal(r.ok, false);
});

test("T1 parseForecast: period mismatch fails", () => {
  const b = baseForecast();
  b.picks[0].period_end_ms -= H;
  const r = parseForecast(b);
  assert.equal(r.ok, false);
});

test("T1 parseForecast: uppercase receipt hex fails", () => {
  const b = baseForecast();
  b.picks[0].receipt_sha256 = "A".repeat(64);
  const r = parseForecast(b);
  assert.equal(r.ok, false);
});

test("T2 forecastSha256: field order invariant", () => {
  const a = parseForecast(baseForecast()).forecast;
  const b = JSON.parse(JSON.stringify(a));
  const reordered = {
    made_at_ms: b.made_at_ms,
    picks: b.picks,
    question: b.question,
    role: b.role,
    v: b.v,
    answer_source: b.answer_source,
    rule: b.rule,
  };
  assert.equal(forecastSha256(a), forecastSha256(reordered));
  assert.equal(forecastSha256(a), jcsSha256Hex(a));
});

test("T2 forecastSha256: single pick change alters hash", () => {
  const a = parseForecast(baseForecast()).forecast;
  const b = parseForecast(baseForecast({ picks: [{ ...baseForecast().picks[0], value_dc: 101 }, baseForecast().picks[1]] }))
    .forecast;
  assert.notEqual(forecastSha256(a), forecastSha256(b));
});

test("T3 proofOf: null anchor is local_only", () => {
  const f = parseForecast(baseForecast()).forecast;
  assert.deepEqual(proofOf(f, null), { ok: true, kind: "local_only" });
});

test("T3 proofOf: wrong sha256 fails", () => {
  const f = parseForecast(baseForecast()).forecast;
  assert.deepEqual(proofOf(f, { sha256: "0".repeat(64), anchored_at_ms: f.question.start_ms - 1 }), { ok: false });
});

test("T3 proofOf: before start by 1ms", () => {
  const f = parseForecast(baseForecast()).forecast;
  assert.deepEqual(proofOf(f, { sha256: forecastSha256(f), anchored_at_ms: f.question.start_ms - 1 }), {
    ok: true,
    kind: "before_start",
  });
});

test("T3 proofOf: at start is after_start", () => {
  const f = parseForecast(baseForecast()).forecast;
  assert.deepEqual(proofOf(f, { sha256: forecastSha256(f), anchored_at_ms: f.question.start_ms }), {
    ok: true,
    kind: "after_start",
  });
});

test("T3 proofOf: after start", () => {
  const f = parseForecast(baseForecast()).forecast;
  assert.deepEqual(proofOf(f, { sha256: forecastSha256(f), anchored_at_ms: f.question.start_ms + 1 }), {
    ok: true,
    kind: "after_start",
  });
});

// ---- T4: the shape api.weather.gov really returns (temperature.qualityControl, station as a URL) ----
const KSEA = JSON.parse(readFileSync(new URL("./fixtures/nws-ksea-2026-12-31.json", import.meta.url), "utf8"));
const KSEA_DAY = { kind: "temp_max", station: "KSEA", start_ms: Date.parse("2026-12-31T08:00:00Z"), end_ms: Date.parse("2027-01-01T08:00:00Z") };

function obs(iso, celsius, qc = "V", over = {}) {
  return { properties: { station: "https://api.weather.gov/stations/KORD", timestamp: iso, temperature: { unitCode: "wmoUnit:degC", value: celsius, qualityControl: qc }, ...over } };
}
const page = (...features) => [{ features }];
const AT = "2024-01-01T00:00:00+00:00";

test("T4 a real page is read, and the day is scored at its maximum", () => {
  const r = nwsObservations([KSEA], "KSEA");
  assert.equal(r.ok, true);
  assert.equal(r.rows.length, 109);
  const now = KSEA_DAY.end_ms + 3 * H;
  const a = answerOf({ question: KSEA_DAY, rows: r.rows, complete: true, now_ms: now, fetched_at_ms: now });
  assert.equal(a.status, "scored");
  assert.deepEqual([a.value_dc, a.rows_count], [90, 109]);
});

test("T4 only the marks C, S, V, G and T are used, and the rest drop that row", () => {
  for (const qc of ["C", "S", "V", "G", "T"]) assert.deepEqual(nwsObservations(page(obs(AT, 1.2, qc)), "KORD"), { ok: true, rows: [{ t_ms: Date.parse(AT), value_dc: 12 }] });
  for (const qc of ["Z", "X", "Q", "B", "v", "", "new", undefined, null, 1]) {
    const feature = obs(AT, 1.2);
    feature.properties.temperature.qualityControl = qc;
    assert.deepEqual(nwsObservations(page(feature), "KORD"), { ok: true, rows: [] }, String(qc));
  }
});

test("T4 a null value drops the row, and -0 is 0", () => {
  assert.deepEqual(nwsObservations(page(obs(AT, null, "Z")), "KORD"), { ok: true, rows: [] });
  assert.equal(Object.is(nwsObservations(page(obs(AT, -0)), "KORD").rows[0].value_dc, 0), true);
});

test("T4 another station, another unit or a malformed field fails the whole read", () => {
  const good = obs("2024-01-01T01:00:00+00:00", 1);
  const bad = [
    obs(AT, 1, "V", { station: "https://api.weather.gov/stations/KXRD" }),
    obs(AT, 1, "V", { station: undefined }),
    obs(AT, 1, "V", { temperature: { unitCode: "wmoUnit:degF", value: 1, qualityControl: "V" } }),
    obs(AT, null, "V", { temperature: { unitCode: "wmoUnit:degF", value: null, qualityControl: "Z" } }),
    obs(AT, "1"),
    obs("2024-01-01T00:00:00", 1),
    obs("soon", 1),
    obs(AT, 1, "V", { temperature: undefined }),
    {},
  ];
  for (const feature of bad) assert.deepEqual(nwsObservations(page(good, feature), "KORD"), { ok: false }, JSON.stringify(feature));
  assert.deepEqual(nwsObservations([{}], "KORD"), { ok: false });
});

test("T4 two reports at one time: the same value is one row, another value keeps both", () => {
  assert.equal(nwsObservations(page(obs(AT, 1), obs(AT, 1)), "KORD").rows.length, 1);
  assert.equal(nwsObservations(page(obs(AT, 1), obs(AT, 2), obs(AT, 1)), "KORD").rows.length, 2);
});

test("T4 a temperature outside -90 to 60 degrees drops that row", () => {
  for (const v of [60, -90]) assert.equal(nwsObservations(page(obs(AT, v)), "KORD").rows.length, 1);
  for (const v of [60.1, -90.1, 1e20]) assert.deepEqual(nwsObservations(page(obs(AT, v)), "KORD"), { ok: true, rows: [] });
});

// ---- T5 ----
const Q = baseQuestion();
const READY = Q.end_ms + 3 * H;
const ask = (over = {}) => answerOf({ question: Q, rows: hourlyRows(Q.start_ms, Q.end_ms, 50), complete: true, now_ms: READY, fetched_at_ms: READY, ...over });

test("T5 the order is pending, incomplete, too_late", () => {
  assert.deepEqual(ask({ now_ms: READY - 1, fetched_at_ms: READY - 1 }), { status: "pending" });
  assert.equal(ask().status, "scored");
  const late = Q.start_ms + 6 * 24 * H;
  assert.equal(ask({ now_ms: late }).status, "scored");
  assert.deepEqual(ask({ now_ms: late + 1 }), { status: "unscored", reason: "too_late" });
  for (const complete of [false, undefined, 1, "true"]) assert.deepEqual(ask({ now_ms: late + 1, complete }), { status: "incomplete" });
});

test("T5 rows fetched before the wait ended, or an unreadable time, never fix an answer", () => {
  assert.deepEqual(ask({ now_ms: READY + H, fetched_at_ms: READY - 1 }), { status: "incomplete" });
  for (const bad of [NaN, undefined, 1.5, Infinity]) {
    assert.deepEqual(ask({ now_ms: bad }), { status: "incomplete" });
    assert.deepEqual(ask({ fetched_at_ms: bad }), { status: "incomplete" });
  }
  assert.deepEqual(ask({ fetched_at_ms: READY + 1 }), { status: "incomplete" });
});

test("T5 a hole of exactly two hours is scored, and one millisecond more is not, at the start, middle and end", () => {
  const all = hourlyRows(Q.start_ms, Q.end_ms, 50);
  const holes = { start: [Q.start_ms, Q.start_ms + 2 * H], middle: [Q.start_ms + 5 * H, Q.start_ms + 7 * H], end: [Q.end_ms - 2 * H, Q.end_ms] };
  for (const [name, [from, to]] of Object.entries(holes)) {
    const kept = all.filter((r) => (name === "start" ? r.t_ms >= to : name === "end" ? r.t_ms <= from : r.t_ms <= from || r.t_ms >= to));
    assert.equal(ask({ rows: kept }).status, "scored", name);
    const wider = kept.map((r) => (r.t_ms === (name === "end" ? from : to) ? { ...r, t_ms: r.t_ms + (name === "end" ? -1 : 1), value_dc: 400 } : r));
    assert.deepEqual(ask({ rows: wider }), { status: "unscored", reason: "gap" }, name);
  }
  assert.deepEqual(ask({ rows: [] }), { status: "unscored", reason: "gap" });
});

test("T5 two values at one time inside the window is a conflict, and outside it is not", () => {
  const rows = hourlyRows(Q.start_ms, Q.end_ms, 50);
  assert.deepEqual(ask({ rows: [...rows, { t_ms: Q.start_ms + H, value_dc: 51 }] }), { status: "unscored", reason: "conflict" });
  assert.equal(ask({ rows: [...rows, { t_ms: Q.end_ms, value_dc: 1 }, { t_ms: Q.end_ms, value_dc: 2 }] }).status, "scored");
});

test("T5 the start is in the window and the end is not", () => {
  const rows = hourlyRows(Q.start_ms, Q.end_ms, 50);
  assert.equal(ask({ rows: [{ t_ms: Q.start_ms, value_dc: 90 }, ...rows.slice(1)] }).value_dc, 90);
  assert.equal(ask({ rows: [...rows, { t_ms: Q.end_ms, value_dc: 300 }] }).value_dc, 50);
});

// ---- T6 ----
const scored = (value_dc) => ({ status: "scored", value_dc, rows_sha256: "a".repeat(64), rows_count: 24, fetched_at_ms: READY });
const GAP = { status: "unscored", reason: "gap" };

test("T6 errors are absolute, and the baseline is yesterday's maximum against today's", () => {
  const f = baseForecast();
  assert.deepEqual(scoreForecast(f, scored(104), scored(90)), { picks: [{ shop: SHOP_A, error_dc: 4 }, { shop: SHOP_B, error_dc: 6 }], baseline_error_dc: 14 });
  assert.equal(scoreForecast(f, scored(104), null).baseline_error_dc, null);
  assert.equal(scoreForecast(f, scored(104), GAP).baseline_error_dc, null);
  for (const a of [GAP, { status: "pending" }, { status: "incomplete" }]) {
    assert.deepEqual(scoreForecast(f, a, scored(90)), { picks: [{ shop: SHOP_A, error_dc: null }, { shop: SHOP_B, error_dc: null }], baseline_error_dc: null });
  }
});

// ---- T7 ----
const BEFORE = { ok: true, kind: "before_start" };
function entry({ station = "KORD", day = 0, a = 100, b = 110, answer = scored(100), proof = BEFORE, made = H, hours = 24, shops = [SHOP_A, SHOP_B], shift = 0 } = {}) {
  const start_ms = Q.start_ms + day * 24 * H + shift * H;
  const end_ms = start_ms + hours * H;
  const pick = (shop, value_dc) => ({ shop, value_dc, period_start_ms: start_ms, period_end_ms: end_ms, receipt_sha256: RECEIPT_A });
  const picks = [[SHOP_A, a], [SHOP_B, b]].filter(([s]) => shops.includes(s)).map(([s, v]) => pick(s, v));
  return { forecast: { ...baseForecast(), question: { kind: "temp_max", station, start_ms, end_ms }, picks, made_at_ms: start_ms - made }, proof, answer };
}
const pair = (forecasts, over = {}) => pairedDays({ shops: [SHOP_A, SHOP_B], stations: ["KORD"], forecasts, ...over });
const DAY0 = Q.start_ms / (24 * H);

test("T7 only forecasts fixed before the start are used", () => {
  assert.deepEqual(pair([entry()]), { ok: true, shops: [SHOP_A, SHOP_B], days: [{ day: DAY0, diff: -10 }] });
  for (const proof of [{ ok: true, kind: "local_only" }, { ok: true, kind: "after_start" }, { ok: false }]) assert.deepEqual(pair([entry({ proof })]).days, []);
});

test("T7 of two forecasts for one question the earlier is used, even when the later is closer", () => {
  const early = entry({ a: 200, b: 100, made: 9 * H });
  const late = entry({ a: 100, b: 100, made: H });
  for (const list of [[early, late], [late, early]]) assert.deepEqual(pair(list).days, [{ day: DAY0, diff: 100 }]);
});

test("T7 at the same time the smaller sha256 is used, whatever the errors are", () => {
  const x = entry({ a: 200, b: 100 });
  const y = entry({ a: 100, b: 130 });
  const want = forecastSha256(x.forecast) < forecastSha256(y.forecast) ? 100 : -30;
  for (const list of [[x, y], [y, x]]) assert.deepEqual(pair(list).days, [{ day: DAY0, diff: want }]);
});

test("T7 the chosen forecast is not replaced when it lacks a shop or a score", () => {
  assert.deepEqual(pair([entry({ made: 9 * H, shops: [SHOP_A] }), entry()]).days, []);
  assert.deepEqual(pair([entry({ made: 9 * H, answer: GAP }), entry()]).days, []);
});

test("T7 a day counts only when every city has both shops, and the cities are added", () => {
  const stations = ["KORD", "KSEA"];
  const list = [entry(), entry({ station: "KSEA", a: 150, b: 100 }), entry({ day: 1 }), entry({ day: 1, station: "KSEA", answer: GAP }), entry({ day: 2 })];
  assert.deepEqual(pair(list, { stations }).days, [{ day: DAY0, diff: 40 }]);
});

test("T7 two windows in one city and day, and unusable input, are refused", () => {
  assert.equal(pair([entry(), entry({ hours: 12 })]).ok, false);
  assert.equal(pair([entry(), entry({ shift: 1 })]).ok, false);
  assert.equal(pair([entry()], { stations: [] }).ok, false);
  assert.equal(pair([entry()], { stations: ["KORD", "KORD"] }).ok, false);
  assert.equal(pair([entry()], { shops: [SHOP_A, SHOP_A] }).ok, false);
  assert.equal(pair([entry({ a: 1.5 })]).ok, false);
});

// ---- T8 ----
const WEEK = 7 * 24 * H;
const diffs = (list) => list.map((diff, i) => ({ day: 20_000 + i, diff }));
const review = (list, over = {}) => nextShares({ shares: [{ shop: SHOP_A, pct: 50 }, { shop: SHOP_B, pct: 50 }], shops: [SHOP_A, SHOP_B], days: diffs(list), last_review_ms: 0, now_ms: WEEK, ...over });
const fill = (n, v) => Array.from({ length: n }, () => v);
const pct = (r) => r.shares.map((s) => s.pct);

test("T8 the larger error loses 10, in both directions and in any order of shares", () => {
  assert.deepEqual([pct(review(fill(14, 10))), review(fill(14, 10)).reason, review(fill(14, 10)).reviewed], [[40, 60], "moved", true]);
  assert.deepEqual(pct(review(fill(14, -10))), [60, 40]);
  const swapped = review(fill(14, 10), { shares: [{ shop: SHOP_B, pct: 50 }, { shop: SHOP_A, pct: 50 }] });
  assert.deepEqual(swapped.shares, [{ shop: SHOP_B, pct: 60 }, { shop: SHOP_A, pct: 40 }]);
});

test("T8 thirteen days or a short week change nothing and do not count as a review", () => {
  assert.deepEqual([review(fill(13, 10)).reason, review(fill(13, 10)).reviewed], ["not_enough_days", false]);
  const soon = review(fill(14, 10), { now_ms: WEEK - 1 });
  assert.deepEqual([pct(soon), soon.reason, soon.reviewed], [[50, 50], "too_soon", false]);
});

test("T8 one outlier, no difference and the exact limit do not move", () => {
  for (const list of [[...fill(13, 2), 21], [...fill(7, 3), ...fill(7, -3)], fill(14, 0)]) {
    const r = review(list);
    assert.deepEqual([pct(r), r.reason, r.reviewed], [[50, 50], "no_clear_difference", true]);
  }
  // n = 26: (4n+21) S1^2 = 125 S1^2 and 25 n S2 = 650 S2, so S1^2 = 5.2 S2 is the limit (S1 = 26, S2 = 130).
  const limit = [...fill(13, 3), ...fill(13, -1)];
  assert.deepEqual([limit.reduce((a, b) => a + b, 0), limit.reduce((a, b) => a + b * b, 0)], [26, 130]);
  assert.equal(review(limit).reason, "no_clear_difference");
  assert.equal(review([...fill(14, 3), ...fill(12, -1)]).reason, "moved");
});

test("T8 a shop keeps at least 10, and three shops never move", () => {
  const at = (a) => review(fill(14, 10), { shares: [{ shop: SHOP_A, pct: a }, { shop: SHOP_B, pct: 100 - a }] });
  assert.deepEqual([pct(at(20)), at(20).reason], [[10, 90], "moved"]);
  assert.deepEqual([pct(at(19)), at(19).reason], [[19, 81], "share_floor"]);
  const three = review(fill(5, 10), { shares: [{ shop: SHOP_A, pct: 40 }, { shop: SHOP_B, pct: 30 }, { shop: "https://gamma.example/svc", pct: 30 }] });
  assert.deepEqual([pct(three), three.reason, three.reviewed], [[40, 30, 30], "too_many_shops", false]);
});

test("T8 input that cannot be trusted is refused", () => {
  const shares = (a, b) => ({ shares: [{ shop: SHOP_A, pct: a }, { shop: SHOP_B, pct: b }] });
  const bad = [shares(60, 50), shares(-10, 110), shares(50.5, 49.5), shares(NaN, 50), { shares: [{ shop: SHOP_A, pct: 100 }] },
    { shops: [SHOP_A, "https://gamma.example/svc"] }, { shops: [SHOP_A, SHOP_A] }, { now_ms: NaN }, { last_review_ms: undefined }, { now_ms: 1, last_review_ms: 2 },
    { days: diffs([...fill(13, 1), 1.5]) }, { days: diffs([...fill(13, 1), NaN]) }, { days: [...diffs(fill(14, 1)), { day: 20_000, diff: 1 }] }, { days: diffs(fill(14, 1)).reverse() }];
  for (const over of bad) assert.equal(review(fill(14, 10), over).ok, false, JSON.stringify(over).slice(0, 80));
});

// ---- T9 ----
test("T9 500 seeded cases: the sum stays 100, a move is 10, no amount appears, and swapping the shops mirrors it", () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 48_271) % 2_147_483_647), seed % n);
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const list = Array.from({ length: 14 + rnd(30) }, () => rnd(21) - 10 + (i % 3) * 4);
    const a = rnd(101);
    const shares = [{ shop: SHOP_A, pct: a }, { shop: SHOP_B, pct: 100 - a }];
    const r = review(list, { shares });
    const mirror = review(list.map((d) => (d === 0 ? 0 : -d)), { shares, shops: [SHOP_B, SHOP_A] });
    assert.deepEqual(mirror, r);
    assert.equal(pct(r).reduce((x, y) => x + y, 0), 100);
    assert.ok(pct(r).every((p, k) => p >= 0 && [0, 10].includes(Math.abs(p - shares[k].pct))));
    assert.deepEqual(Object.keys(r).sort(), ["ok", "reason", "reviewed", "shares"]);
    seen.add(r.reason);
  }
  assert.deepEqual([...seen].sort(), ["moved", "no_clear_difference", "share_floor"]);
});

test("T12 a window of 6 hours, one pick and eight picks are accepted", () => {
  const start_ms = Q.start_ms;
  const short = baseForecast({ question: { start_ms, end_ms: start_ms + 6 * H } });
  short.question = { kind: "temp_max", station: "KORD", start_ms, end_ms: start_ms + 6 * H };
  short.picks = short.picks.map((p) => ({ ...p, period_start_ms: start_ms, period_end_ms: start_ms + 6 * H }));
  assert.equal(parseForecast(short).ok, true);
  const b = baseForecast();
  const [pick] = b.picks;
  assert.equal(parseForecast({ ...b, picks: [pick] }).ok, true);
  assert.equal(parseForecast({ ...b, picks: [..."abcdefgh"].map((c) => ({ ...pick, shop: `https://${c}.example/svc` })) }).ok, true);
});

test("T11 input that cannot be read is refused, and nothing throws", () => {
  const rows = hourlyRows(Q.start_ms, Q.end_ms, -50);
  for (const value_dc of [NaN, null, undefined, 1.5]) {
    assert.deepEqual(ask({ rows: rows.map((r, i) => (i === 12 ? { ...r, value_dc } : r)) }), { status: "incomplete" });
    const r = scoreForecast(baseForecast(), scored(value_dc), scored(1));
    assert.deepEqual([r.picks.map((p) => p.error_dc), r.baseline_error_dc], [[null, null], null]);
    assert.equal(scoreForecast(baseForecast(), scored(1), scored(value_dc)).baseline_error_dc, null);
  }
  const broken = rows.map((r, i) => (i === 12 ? { ...r, value_dc: NaN } : r));
  assert.deepEqual(ask({ rows: broken, now_ms: READY - 1, fetched_at_ms: READY - 1 }), { status: "pending" });
  assert.deepEqual(ask({ rows: broken, now_ms: Q.start_ms + 6 * 24 * H + 1 }), { status: "unscored", reason: "too_late" });
  for (const bad of [null, undefined]) {
    assert.deepEqual(answerOf(bad), { status: "incomplete" });
    assert.deepEqual(scoreForecast(bad, scored(1), null), { picks: [], baseline_error_dc: null });
    assert.deepEqual(scoreForecast({ picks: [bad] }, scored(1), null), { picks: [], baseline_error_dc: null });
    assert.deepEqual(scoreForecast(baseForecast(), bad, bad).picks.map((p) => p.error_dc), [null, null]);
  }
  assert.deepEqual(scoreForecast({ picks: [{ shop: SHOP_A, value_dc: NaN }] }, scored(1), null).picks, [{ shop: SHOP_A, error_dc: null }]);
  // eslint-disable-next-line no-sparse-arrays
  const holes = [{ day: 1, diff: 1 }, , { day: 2, diff: 1 }];
  for (const bad of [null, undefined, {}, 1]) {
    assert.deepEqual(nwsObservations(bad, "KORD"), { ok: false });
    assert.deepEqual(ask({ rows: bad }), { status: "incomplete" });
    assert.deepEqual(ask({ question: bad }), { status: "incomplete" });
    if (bad !== null) assert.deepEqual(proofOf(baseForecast(), bad), { ok: false });
    for (const key of ["shops", "stations", "forecasts"]) assert.equal(pair([entry()], { [key]: bad }).ok, false);
    assert.equal(pair([bad]).ok, false);
    for (const key of ["shops", "shares", "days"]) assert.equal(review(fill(14, 10), { [key]: bad }).ok, false);
  }
  assert.equal(review([], { days: holes }).ok, false);
  assert.deepEqual(ask({ rows: [rows[0], , rows[1]] }), { status: "incomplete" });
});

test("T12 the limits themselves are accepted", () => {
  const b = baseForecast();
  b.picks[0].value_dc = -900;
  b.picks[1].value_dc = 600;
  b.made_at_ms = b.question.start_ms - 72 * H;
  assert.equal(parseForecast(b).ok, true);
  b.picks[1].value_dc = 601;
  assert.equal(parseForecast(b).ok, false);
});

test("T10 package exports omit scored-buyer", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const keys = Object.keys(pkg.exports ?? {});
  assert.ok(!keys.some((k) => k.includes("scored-buyer")));
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.ok(!index.includes("scored-buyer"));
});

test("celsiusToDc and fahrenheitToDc", () => {
  assert.equal(celsiusToDc(0), 0);
  assert.equal(fahrenheitToDc(32), 0);
  assert.equal(fahrenheitToDc(212), 1000);
});