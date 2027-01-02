// Every part of the scored forecast buyer together, for 36 days: real files, a simulated chain and shops that fail. No network, no money.
import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { runExample } from "../../../examples/scored-forecast-buyer/run-day.mjs";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { stationPlace } from "../dist/scored-buyer/places.js";
import { payToOf } from "./_safe-pay-harness.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The clocks in both cities change on 14 March. */
const START = Date.parse("2027-03-01T00:00:00Z");
const CLOSE = "https://forecast-close.example/daily";
const WIDE = "https://forecast-wide.example/daily";
const STATIONS = ["KSEA", "KBOS"];
const CAP = 1500;
const dateAt = (day) => new Date(START + day * DAY).toISOString().slice(0, 10);
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.000/g, "");

/** One saved file of observations for each city and day, as the archive job writes them. */
function saveObservations(folder, temps, skip) {
  for (const [key, tenths] of Object.entries(temps)) {
    if (skip.includes(key)) continue;
    const [station, date] = key.split(" ");
    const w = localDayWindow(date, stationPlace(station).timeZone);
    const features = [];
    for (let t = w.start_ms; t < w.end_ms + 4 * HOUR; t += HOUR) {
      const value = t < w.end_ms && t - w.start_ms === 15 * HOUR ? tenths / 10 : tenths / 10 - 4;
      features.push({ properties: { station: `https://api.weather.gov/stations/${station}`, timestamp: new Date(t).toISOString(), temperature: { unitCode: "wmoUnit:degC", value, qualityControl: "V" } } });
    }
    const body = JSON.stringify({ features });
    mkdirSync(join(folder, station), { recursive: true });
    writeFileSync(join(folder, station, `${stamp(w.start_ms)}_${stamp(w.end_ms + 4 * HOUR)}_${createHash("sha256").update(body).digest("hex").slice(0, 16)}.json.gz`), gzipSync(body, { level: 1 }));
  }
}

const inRoot = (fn) => async () => {
  const root = mkdtempSync(join(tmpdir(), "scored-days-"));
  try {
    await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** Runs the worker until all days are done. A killed worker is started again and goes on with the next run. */
async function live(root, scene) {
  mkdirSync(root, { recursive: true });
  const temps = {};
  for (let d = 0; d < scene.days + 3; d += 1) {
    if (scene.fx) continue;
    for (const s of STATIONS) temps[`${s} ${dateAt(d)}`] = 60 + (createHash("sha256").update(`${s}${d}`).digest()[0] % 120);
  }
  // The rate of each day, up to the bank day after a long weekend.
  for (let d = 0; scene.fx && d < scene.days + 8; d += 1) temps[`EUR-USD ${dateAt(d)}`] = 10_800 + (createHash("sha256").update(`fx${d}`).digest()[0] % 120);
  const config = {
    history_dir: join(root, "history"), journal_dir: join(root, "journal"), observations_dir: join(root, "observations"),
    role: "weather", shops: [WIDE, CLOSE], shapes: { [WIDE]: "data_daily", [CLOSE]: "data_daily" }, stations: STATIONS,
    price_cap_units: CAP, day_budget_units: 4 * CAP, started_ms: START, shares: [{ shop: WIDE, pct: 50 }, { shop: CLOSE, pct: 50 }], ...scene.config,
  };
  if (scene.fx) Object.assign(config, { role: "fx", stations: ["EUR-USD"], shapes: { [WIDE]: "fx_rate", [CLOSE]: "fx_rate" }, observations_dir: undefined });
  else saveObservations(config.observations_dir, temps, scene.skip ?? []);
  const none = { down: { shop: 0, days: [] }, broken: {}, crashes: [] };
  writeFileSync(join(root, "scene.json"), JSON.stringify({ ...none, ...scene, config, temps, prices: [1400, 1000], payTo: [payToOf(0), payToOf(1)], off: [30, 2] }));
  const worker = fileURLToPath(new URL("./_scored-days-worker.mjs", import.meta.url));
  const go = () => new Promise((done) => {
    const child = spawn(process.execPath, [worker, root], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code, signal) => done({ code, signal, err }));
  });
  for (let i = 0; i < (scene.crashes ?? []).length; i += 1) assert.deepEqual([(await go()).signal, i], ["SIGKILL", i]);
  const last = await go();
  assert.deepEqual([last.code, last.signal], [0, null], last.err);
  const rows = (name) => readFileSync(join(root, name), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { config, signed: rows("signed.jsonl"), moved: rows("moved.jsonl"), results: rows("results.jsonl"), ...JSON.parse(readFileSync(join(root, "end.json"), "utf8")) };
}

const DAYS = 36;
const DOWN = [3, 4, 5, 6, 7];
const FAULTS = {
  days: DAYS, down: { shop: 1, days: DOWN }, broken: { shop: 0, station: "KBOS", day: 9 }, skip: [`KSEA ${dateAt(12)}`, `KBOS ${dateAt(15)}`],
};
const buyKey = (p) => `${p.shop} ${p.station} ${p.local_date}`;

/** What has to be true of the money, whatever happened. */
function checkMoney({ config, moved, signed, results, history }) {
  assert.deepEqual(results.filter((r) => !r.ok || r.stopped), []);
  const byDay = new Map();
  for (const m of moved) byDay.set(m.day, (byDay.get(m.day) ?? 0) + Number(m.value));
  for (const [day, units] of byDay) assert.ok(units <= config.day_budget_units, `day ${day}: ${units}`);
  assert.equal(new Set(signed.map((s) => s.nonce)).size, signed.length);
  const onChain = moved.map((m) => `${config.shops[m.shop]} ${m.station} ${m.date ?? dateAt(m.day + 2)} ${m.value}`).sort();
  assert.equal(new Set(onChain).size, onChain.length, "one payment for one shop, city and date");
  assert.deepEqual(history.purchases.filter((p) => p.paid_units > 0).map((p) => `${buyKey(p)} ${p.paid_units}`).sort(), onChain, "the history holds what the chain holds");
  assert.ok(history.purchases.every((p) => ["delivered", "not_delivered", "not_paid"].includes(p.state)), "nothing is left open");
}
const fxDate = ({ end_ms }) => new Date(end_ms).toISOString().slice(0, 10);
/** A review comes in the evening, after the run at noon has read the observations. */
const reviewsOf = ({ reviews }) => reviews.map((r) => [(r.at_ms - START - 23 * HOUR) / DAY, r.reason, r.shares.find((s) => s.shop === CLOSE).pct]);

// Most of the time is spent waiting for the disk.
describe("scored forecast buyer, all parts", { concurrency: true }, () => {
  test("36 days with a shop that is down, a broken answer and lost observations", inRoot(async (root) => {
    const r = await live(root, FAULTS);
    checkMoney(r);
    const { purchases, forecasts, observations } = r.history;
    assert.equal(purchases.length, DAYS * 4);
    assert.equal(r.signed.length, r.moved.length);
    assert.deepEqual(purchases.filter((p) => p.state !== "delivered").map(buyKey).sort(), DOWN.flatMap((d) => STATIONS.map((s) => `${CLOSE} ${s} ${dateAt(d + 2)}`)).sort(), "only the shop that was down was not paid");
    assert.ok(r.results.every((x) => x.planned === (x.run % 2 ? 0 : 4)), "the second run of a day has nothing to buy");
    // A day without one of the two forecasts has nothing to compare.
    assert.equal(forecasts.length, (DAYS - DOWN.length) * 2 - 1);
    assert.ok(forecasts.slice(0, -2).every((f) => f.anchor.anchored_at_ms < f.forecast.question.start_ms));
    assert.ok(!observations.some((o) => FAULTS.skip.includes(`${o.station} ${o.local_date}`)));
    // Five days of a shop that was down, one broken answer and two lost observations leave fourteen usable days on day 24.
    assert.deepEqual(reviewsOf(r), [[24, "moved", 60], [31, "moved", 70]]);
    assert.deepEqual(r.results.filter((x) => x.day === 24 || x.day === 23).map((x) => x.usable), [13, 13, 14, 14]);
  }));

  test("36 days in which the process is killed at four points of a payment", inRoot(async (root) => {
    const crashes = [{ day: 11, at: "signed" }, { day: 14, at: "moved" }, { day: 17, at: "answer" }, { day: 20, at: "stored" }];
    const r = await live(root, { ...FAULTS, crashes });
    checkMoney(r);
    assert.equal(r.signed.length, r.moved.length + 1, "the authorization that was signed and never sent moved nothing");
    const lost = (day) => r.history.purchases.find((p) => p.shop === WIDE && p.station === "KSEA" && p.local_date === dateAt(day + 2));
    assert.deepEqual(crashes.map(({ day }) => [lost(day).state, lost(day).paid_units]), [["not_paid", 0], ["not_delivered", 1400], ["not_delivered", 1400], ["delivered", 1400]]);
    assert.equal(r.history.purchases.length, DAYS * 4, "the next run buys what was left");
    // Three days lost their answer, so both reviews come three days later and decide the same.
    assert.deepEqual(reviewsOf(r), [[27, "moved", 60], [34, "moved", 70]]);
  }));

  test("36 days of exchange rates over Easter, with two kills in a payment", inRoot(async (root) => {
    const r = await live(root, { fx: true, days: DAYS, crashes: [{ day: 3, at: "moved" }, { day: 8, at: "signed" }] });
    checkMoney(r);
    const { purchases, forecasts, observations } = r.history;
    const dates = [...new Set(purchases.map((p) => p.local_date))];
    const weekdays = Array.from({ length: 37 }, (_, i) => dateAt(i + 1)).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()));
    assert.deepEqual(dates, weekdays.filter((d) => !["2027-03-26", "2027-03-29"].includes(d)), "every bank day, and no day on which the bank is closed");
    assert.equal(purchases.length, dates.length * 2);
    assert.deepEqual(purchases.filter((p) => p.state !== "delivered").map((p) => [p.shop, p.local_date, p.state, p.paid_units]), [[WIDE, "2027-03-08", "not_delivered", 1400], [WIDE, "2027-03-11", "not_paid", 0]]);
    assert.equal(r.signed.length, r.moved.length + 1, "the authorization that was signed and never sent moved nothing");
    // The two days that lost an answer have no forecast, and the last two days are not out yet.
    const lost = ["2027-03-08", "2027-03-11"];
    assert.deepEqual(forecasts.map((f) => fxDate(f.forecast.question)).sort(), dates.filter((d) => !lost.includes(d)));
    // The first day had begun when a record could hold its forecast. The last one waits for the next run.
    const open = [dates[0], dates.at(-1)];
    for (const { forecast, anchor } of forecasts) assert.equal(open.includes(fxDate(forecast.question)) ? anchor === null : anchor.anchored_at_ms < forecast.question.start_ms, true);
    assert.deepEqual(observations.map((o) => `${o.local_date} ${o.answer.status}`).sort(), dates.slice(0, -2).filter((d) => !lost.includes(d)).map((d) => `${d} scored`));
    // The fourteenth usable day, 23 March, is read at 23:00, and the next run at noon has enough to decide.
    assert.deepEqual(r.reviews.map((v) => [new Date(v.at_ms).toISOString(), v.reason, v.shares.find((x) => x.shop === CLOSE).pct]), [["2027-03-25T12:00:00.000Z", "moved", 60], ["2027-04-01T12:00:00.000Z", "moved", 70]]);
  }));

  test("a budget for one city pays for one city", inRoot(async (root) => {
    const r = await live(root, { days: 2, config: { day_budget_units: 4500 } });
    checkMoney(r);
    assert.deepEqual(r.history.purchases.map((p) => p.station), ["KSEA", "KSEA", "KSEA", "KSEA"]);
  }));

  test("the example pays only when everything it needs is given, and its command line only plans", inRoot(async (root) => {
    const config = { history_dir: join(root, "h"), journal_dir: join(root, "j"), observations_dir: join(root, "o"), role: "weather", shops: [WIDE, CLOSE], shapes: { [WIDE]: "data_daily", [CLOSE]: "data_daily" }, stations: STATIONS, price_cap_units: CAP, day_budget_units: 4 * CAP, started_ms: 0, shares: [{ shop: WIDE, pct: 50 }, { shop: CLOSE, pct: 50 }] };
    const never = () => assert.fail("called");
    const all = { account: {}, fetch: never, rpc: never, anchor: never };
    for (const name of Object.keys(all)) await assert.rejects(runExample({ config, ...all, [name]: undefined, nowMs: never }), { message: `missing_${name}` });
    await assert.rejects(runExample({ config, ...all, nowMs: undefined }), { message: "missing_nowMs" });
    await assert.rejects(runExample({ config: { ...config, journal_dir: "payments" }, ...all, nowMs: never }), { message: "config_not_absolute_journal_dir" });
    const fx = { ...config, role: "fx", stations: ["EUR-USD"], shapes: { [WIDE]: "fx_rate", [CLOSE]: "fx_rate" }, observations_dir: undefined };
    await assert.rejects(runExample({ config: fx, ...all, nowMs: never }), { message: "missing_fetchPublic" });
    await assert.rejects(runExample({ config: { ...config, observations_dir: undefined }, ...all, nowMs: never }), { message: "config_missing_observations_dir" });
    const path = join(root, "config.json");
    writeFileSync(path, JSON.stringify(config));
    const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL("../../../examples/scored-forecast-buyer/run-day.mjs", import.meta.url)), ...args], { encoding: "utf8" });
    const plan = cli(path, "--plan");
    assert.deepEqual([plan.status, plan.stderr, JSON.parse(plan.stdout).actions.map((a) => a.do)], [0, "", ["buy", "buy", "buy", "buy"]]);
    for (const args of [[], [path], [path, "--pay"], [path, "--plan", "x"]]) assert.equal(cli(...args).status, 2);
    writeFileSync(path, JSON.stringify(fx));
    const fxPlan = cli(path, "--plan");
    assert.deepEqual([fxPlan.status, JSON.parse(fxPlan.stdout).actions.map((x) => [x.do, x.station])], [0, [["buy", "EUR-USD"], ["buy", "EUR-USD"]]]);
    assert.deepEqual(readdirSync(root), ["config.json"], "a plan writes nothing");
  }));
});
