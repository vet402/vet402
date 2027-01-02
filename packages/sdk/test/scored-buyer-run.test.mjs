import "./_fresh-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { forecastSha256 } from "../dist/scored-buyer/forecast.js";
import { scoredHistory } from "../dist/scored-buyer/history-file.js";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { stationPlace } from "../dist/scored-buyer/places.js";
import { runScoredDay } from "../dist/scored-buyer/run-day.js";

const A = "https://shop-a.example/forecast";
const B = "https://shop-b.example/forecast";
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = Date.parse("2027-02-01T00:00:00Z");
const NOW = START + 10 * HOUR;
const TARGET = "2027-02-03";
const HASH = "a".repeat(64);
const win = (station, date) => localDayWindow(date, stationPlace(station).timeZone);
const config = (o = {}) => ({ role: "weather", shops: [A, B], stations: ["KSEA"], price_cap_units: 10, day_budget_units: 100, started_ms: START, shares: [{ shop: A, pct: 50 }, { shop: B, pct: 50 }], ...o });
const good = (shop, station, date, units = 10) => {
  const w = win(station, date);
  return { state: "delivered", paid_units: units, receipt_sha256: HASH, read: { value_dc: shop === A ? 130 : 100, period_start_ms: w.start_ms, period_end_ms: w.end_ms } };
};
const UNKNOWN = { state: "unknown", paid_units: 0, receipt_sha256: null, read: null };
const SCORED = { status: "scored", value_dc: 100, rows_sha256: HASH, rows_count: 24, fetched_at_ms: 1 };
const flight = (o = {}) => ({ shop: A, station: "KSEA", local_date: TARGET, at_ms: NOW, state: "in_flight", paid_units: 10, receipt_sha256: null, read: null, ...o });
const buy = (o) => ({ kind: "purchase", purchase: flight(o) });
const inFolder = (fn) => async () => {
  const root = mkdtempSync(join(tmpdir(), "scored-run-"));
  try {
    await fn(join(root, "store"), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const deps = (o = {}) => {
  const calls = [];
  const all = {
    pay: async (x) => good(x.shop, x.station, x.local_date, x.max_units),
    settle: async () => UNKNOWN,
    anchor: async () => null,
    observe: async () => ({ status: "pending" }),
    ...o,
  };
  const logged = Object.fromEntries(Object.entries(all).map(([name, fn]) => [name, async (x) => {
    calls.push(name === "pay" || name === "settle" ? `${name} ${x.shop === A ? "A" : "B"} ${x.station} ${x.local_date}` : name);
    return fn(x);
  }]));
  return { ...logged, calls };
};
const run = (folder, d = deps(), nowMs = NOW, o = {}) => runScoredDay({ config: config(o), store: scoredHistory({ folder }), deps: d, nowMs: () => nowMs });
const states = (folder) => scoredHistory({ folder }).read().history.purchases.map((p) => `${p.shop === A ? "A" : "B"} ${p.state} ${p.paid_units}`);

test("store: a purchase starts in flight, and a known outcome never changes", inFolder((folder) => {
  const s = scoredHistory({ folder });
  assert.deepEqual(s.read(), { history: { purchases: [], forecasts: [], observations: [] }, reviews: [] });
  assert.equal(existsSync(folder), false, "reading makes no folder");
  const done = { ...good(A, "KSEA", TARGET) };
  assert.throws(() => s.add(buy(done)), /purchase_out_of_order/);
  assert.equal(s.add(buy()), true);
  assert.equal(s.add(buy({ at_ms: NOW + 1 })), false);
  assert.throws(() => s.add(buy({ ...done, at_ms: NOW + 1 })), /purchase_out_of_order/);
  assert.throws(() => s.add(buy({ ...done, paid_units: 11 })), /purchase_amount_grew/);
  assert.throws(() => s.add(buy({ state: "unknown", paid_units: 9 })), /purchase_amount_grew/);
  assert.equal(s.add(buy({ state: "unknown" })), true);
  assert.equal(s.add(buy({ state: "unknown" })), false);
  assert.equal(s.add(buy({ ...done, paid_units: 9 })), true);
  assert.equal(s.add(buy(done)), false);
  assert.equal(s.add(buy()), false);
  assert.deepEqual(states(folder), ["A delivered 9"]);
  assert.equal(readdirSync(folder).length, 3, "every version stays");
  assert.deepEqual([statSync(folder).mode & 0o777, statSync(join(folder, readdirSync(folder)[0])).mode & 0o777], [0o700, 0o600]);
}));

test("store: what could not be read back is not written", inFolder((folder) => {
  const s = scoredHistory({ folder });
  const review = { kind: "review", n: 1, at_ms: NOW, shares: config().shares, reason: "moved" };
  for (const bad of [
    buy({ station: "KXXX" }), buy({ local_date: "2027-02-30" }), buy({ paid_units: 0 }), buy({ extra: 1 }), { ...buy(), extra: 1 }, { kind: "other" }, null,
    { kind: "anchor", anchor: { sha256: HASH, anchored_at_ms: -1 } }, { kind: "anchor", anchor: { sha256: "../x", anchored_at_ms: 1 } },
    { kind: "observation", station: "KSEA", local_date: TARGET, answer: { status: "pending" } }, { kind: "observation", station: "KSEA", local_date: TARGET, answer: { status: "unscored", reason: "other" } },
    { kind: "forecast", forecast: {} }, { ...review, n: 0 }, { ...review, shares: null },
  ]) assert.throws(() => s.add(bad), /history_invalid/, JSON.stringify(bad));
  assert.throws(() => s.add({ kind: "anchor", anchor: { sha256: HASH, anchored_at_ms: 1 } }), /history_anchor_alone/);
  assert.throws(() => s.add({ ...review, n: 2 }), /history_review_missing/);
  assert.equal(existsSync(folder), false);
  for (let n = 1; n <= 11; n += 1) assert.equal(s.add({ ...review, n }), true);
  assert.equal(s.add({ ...review, n: 11 }), false);
  assert.deepEqual(s.read().reviews.map((r) => r.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.throws(() => scoredHistory({ folder: "store" }), /folder_not_absolute/);
}));

test("store: a folder that is not whole is an error, and a left over temporary file is not", inFolder(async (folder) => {
  await run(folder);
  await run(folder, deps({ anchor: async (sha256) => ({ sha256, anchored_at_ms: NOW }) }));
  const s = scoredHistory({ folder });
  s.add({ kind: "observation", station: "KSEA", local_date: TARGET, answer: SCORED });
  const whole = s.read();
  const names = readdirSync(folder);
  assert.deepEqual(names.map((n) => n.split(".")[0]).sort(), ["anchor", "forecast", "observation", "purchase", "purchase", "purchase", "purchase"]);
  writeFileSync(join(folder, `.${"0".repeat(32)}.tmp`), "{");
  assert.deepEqual(s.read(), whole);
  for (const other of ["note.txt", "purchase.json", `${names[0]}.bak`]) {
    writeFileSync(join(folder, other), "{}");
    assert.throws(() => s.read(), /history_/, other);
    rmSync(join(folder, other));
  }
  for (const name of names) {
    const path = join(folder, name);
    const text = readFileSync(path, "utf8");
    for (const broken of ["", text.slice(0, -1), "null", "[]"]) {
      writeFileSync(path, broken);
      assert.throws(() => s.read(), /history_invalid/, name);
      assert.throws(() => s.add(buy({ local_date: "2027-02-04" })), /history_invalid/, "nothing is added to a broken history");
    }
    rmSync(path);
    if (/^forecast|\.1\.json$/.test(name)) assert.throws(() => s.read(), /history_|purchase_/, `${name} is missing`);
    writeFileSync(path, text);
    const moved = path.replace(/[0-9a-f](?=\.(\d\.)?json$)/, (c) => (c === "0" ? "1" : "0"));
    renameSync(path, moved);
    assert.throws(() => s.read(), /history_name_mismatch/, name);
    renameSync(moved, `${folder}.kept`);
    symlinkSync(`${folder}.kept`, path);
    assert.throws(() => s.read(), /ELOOP/);
    rmSync(path);
    renameSync(`${folder}.kept`, path);
  }
  assert.deepEqual(s.read(), whole);
}));

test("run: the purchase is stored before it is paid, and then all of it happens in one run", inFolder(async (folder) => {
  const d = deps({
    pay: async (x) => {
      assert.ok(scoredHistory({ folder }).read().history.purchases.some((p) => p.shop === x.shop && p.state === "in_flight" && p.paid_units === x.max_units));
      return good(x.shop, x.station, x.local_date, 7);
    },
    anchor: async (sha256) => ({ sha256, anchored_at_ms: NOW }),
  });
  const r = await run(folder, d);
  assert.deepEqual(d.calls, [`pay A KSEA ${TARGET}`, `pay B KSEA ${TARGET}`, "anchor"]);
  const sha256 = forecastSha256(scoredHistory({ folder }).read().history.forecasts[0].forecast);
  assert.deepEqual(r.did, [
    { do: "buy", shop: A, station: "KSEA", local_date: TARGET, result: "delivered" },
    { do: "buy", shop: B, station: "KSEA", local_date: TARGET, result: "delivered" },
    { do: "fix", station: "KSEA", sha256, result: "done" },
    { do: "anchor", sha256, result: "done" },
  ]);
  assert.deepEqual([r.ok, r.stopped, r.summary.asked, r.summary.fixed, r.summary.before_start], [true, null, 1, 1, 1]);
  assert.deepEqual(states(folder), ["A delivered 7", "B delivered 7"]);
  const again = deps();
  assert.deepEqual([(await run(folder, again)).did, again.calls], [[], []]);
}));

test("run: an outcome that is not clear is unknown at the full amount, and ends the buying", async () => {
  const w = good(A, "KSEA", TARGET);
  for (const [name, pay] of Object.entries({
    throws: async () => { throw new Error("secret words"); },
    unknown: async () => UNKNOWN,
    nothing: async () => undefined,
    tooMuch: async () => ({ ...w, paid_units: 11 }),
    stillOpen: async () => ({ ...w, state: "in_flight", receipt_sha256: null, read: null }),
    otherState: async () => ({ ...w, state: "paid" }),
    freeDelivery: async () => ({ ...w, paid_units: 0 }),
    paidNothing: async () => ({ ...UNKNOWN, state: "not_paid", paid_units: 5 }),
    badReceipt: async () => ({ ...w, receipt_sha256: "x" }),
    badRead: async () => ({ ...w, read: { value_dc: 1.5, period_start_ms: 1, period_end_ms: 2 } }),
    readWithMore: async () => ({ ...w, read: { ...w.read, body: "x" } }),
    getter: async () => ({ get state() { throw new Error("x"); } }),
  })) {
    await inFolder(async (folder) => {
      const d = deps({ pay });
      const r = await run(folder, d);
      assert.deepEqual([r.ok, r.stopped, d.calls, states(folder)], [true, "pay_unknown", [`pay A KSEA ${TARGET}`], ["A unknown 10"]], name);
      assert.doesNotMatch(JSON.stringify(r), /secret/);
      const next = deps();
      const r2 = await run(folder, next, NOW + 1);
      assert.deepEqual([r2.ok, r2.stopped, next.calls], [true, null, []], `${name}: the day stays closed`);
    })();
  }
});

test("run: not paid and not delivered are clear, so the buying goes on", async () => {
  for (const [o, kept] of [[{ state: "not_paid", paid_units: 0, receipt_sha256: null, read: null }, "not_paid 0"], [{ state: "not_delivered", paid_units: 10, receipt_sha256: null, read: null }, "not_delivered 10"]]) {
    await inFolder(async (folder) => {
      const r = await run(folder, deps({ pay: async () => o }));
      assert.deepEqual([r.stopped, states(folder), r.summary.fixed], [null, [`A ${kept}`, `B ${kept}`], 0]);
    })();
  }
});

test("run: an open payment is settled ten minutes after it started, and never paid again", inFolder(async (folder) => {
  scoredHistory({ folder }).add(buy());
  const early = deps({ settle: async () => good(A, "KSEA", TARGET) });
  await run(folder, early, NOW + 10 * MIN - 1);
  assert.deepEqual([early.calls, states(folder)], [[], ["A in_flight 10"]]);
  for (const settle of [async () => UNKNOWN, async () => { throw new Error("x"); }, async () => ({ ...good(A, "KSEA", TARGET), paid_units: 11 })]) {
    const d = deps({ settle });
    const r = await run(folder, d, NOW + 10 * MIN);
    assert.deepEqual([r.ok, d.calls, states(folder)], [true, [`settle A KSEA ${TARGET}`], ["A unknown 10"]]);
  }
  const d = deps({ settle: async (p) => (assert.equal(p.state, "unknown"), good(A, "KSEA", TARGET, 8)) });
  const r = await run(folder, d, NOW + HOUR);
  assert.deepEqual([d.calls, states(folder), r.did[0].result], [[`settle A KSEA ${TARGET}`, `pay B KSEA ${TARGET}`, "anchor"], ["A delivered 8", "B delivered 10"], "delivered"]);
}));

test("run: an anchor or an answer that fails is asked for again, and nothing wrong is stored", inFolder(async (folder) => {
  await run(folder);
  for (const [anchor, result] of [
    [async () => { throw new Error("x"); }, "failed"], [async () => ({ sha256: HASH, anchored_at_ms: NOW }), "failed"], [async (sha256) => ({ sha256, anchored_at_ms: 1.5 }), "failed"],
    [async () => undefined, "failed"], [async () => null, "waiting"], [async (sha256) => ({ sha256, anchored_at_ms: NOW, more: 1 }), "done"],
  ]) assert.deepEqual((await run(folder, deps({ anchor }))).did.map((x) => `${x.do} ${x.result}`), [`anchor ${result}`]);
  const after = win("KSEA", TARGET).end_ms + 3 * HOUR;
  const pay = async () => ({ ...UNKNOWN, state: "not_paid" });
  await run(folder, deps({ pay }), after);
  for (const [observe, result] of [
    [async () => { throw new Error("x"); }, "failed"], [async () => ({ status: "unscored", reason: "secret" }), "failed"], [async () => null, "failed"],
    [async () => ({ status: "pending" }), "pending"], [async () => ({ status: "incomplete" }), "incomplete"], [async () => SCORED, "scored"],
  ]) assert.deepEqual((await run(folder, deps({ observe, pay }), after)).did.map((x) => `${x.do} ${x.result}`), [`observe ${result}`]);
  const r = await run(folder, deps({ pay }), after);
  assert.deepEqual([r.did, r.summary.scored, r.summary.error_by_shop.map((e) => e.mean_dc)], [[], 1, [30, 0]]);
}));

test("run: settings or a history that cannot be used ask for nothing", inFolder(async (folder) => {
  const d = deps();
  const bad = () => run(folder, d, NOW + HOUR, { stations: [] });
  assert.deepEqual(await bad(), { ok: false, did: [], problems: ["stations_invalid"] });
  scoredHistory({ folder }).add(buy());
  assert.deepEqual([await bad(), d.calls], [{ ok: false, did: [], problems: ["stations_invalid"] }, []], "an open payment is not asked about either");
  writeFileSync(join(folder, "note.txt"), "x");
  assert.deepEqual(await run(folder, d), { ok: false, did: [], problems: ["history_other_file"] });
  const broken = { read: () => { throw new Error("secret words"); }, add: () => true };
  assert.deepEqual(await runScoredDay({ config: config(), store: broken, deps: d, nowMs: () => NOW }), { ok: false, did: [], problems: ["run_failed"] });
  assert.deepEqual(d.calls, []);
}));

test("run: a purchase that another run started first ends the buying", inFolder(async (folder) => {
  const s = scoredHistory({ folder });
  const d = deps();
  const store = { read: () => s.read(), add: (r) => (r.kind === "purchase" && r.purchase.shop === B && s.add(buy({ shop: B, at_ms: NOW - 1 })), s.add(r)) };
  const r = await runScoredDay({ config: config({ stations: ["KSEA", "KORD"] }), store, deps: d, nowMs: () => NOW });
  assert.deepEqual([r.ok, r.stopped, d.calls, states(folder)], [true, "another_run", [`pay A KSEA ${TARGET}`], ["B in_flight 10", "A delivered 10"]]);
}));

test("run: of two runs at once one buys, and no purchase is paid twice", inFolder(async (folder) => {
  const d = deps({ pay: async (x) => (await new Promise((r) => setTimeout(r, 5)), good(x.shop, x.station, x.local_date)) });
  const both = await Promise.all([run(folder, d, NOW, { stations: ["KSEA", "KORD"] }), run(folder, d, NOW, { stations: ["KSEA", "KORD"] })]);
  assert.deepEqual(both.map((r) => r.ok), [true, true]);
  assert.equal(d.calls.filter((c) => c.startsWith("pay")).length, 4);
  assert.equal(new Set(d.calls.filter((c) => c.startsWith("pay"))).size, 4);
}));

test("run: of eight processes at once one pays each purchase, also when one of them is killed", inFolder(async (folder, root) => {
  const dist = new URL("../dist/scored-buyer/", import.meta.url).href;
  const child = join(root, "child.mjs");
  writeFileSync(child, `import { appendFileSync } from "node:fs";
import { runScoredDay } from "${dist}run-day.js";
import { scoredHistory } from "${dist}history-file.js";
const [folder, log, kill] = process.argv.slice(2);
const pay = async (x) => {
  appendFileSync(log, x.shop + x.station + "\\n");
  if (kill) process.kill(process.pid, "SIGKILL");
  return ${JSON.stringify(good(A, "KSEA", TARGET))};
};
const no = async () => null;
await runScoredDay({ config: ${JSON.stringify(config())}, store: scoredHistory({ folder }), deps: { pay, settle: no, anchor: no, observe: no }, nowMs: () => ${NOW} });`);
  const log = join(root, "log");
  const go = (...args) => new Promise((r) => spawn(process.execPath, [child, folder, log, ...args], { stdio: "inherit" }).on("exit", (_c, signal) => r(signal)));
  assert.equal(await go("kill"), "SIGKILL");
  await Promise.all(Array.from({ length: 8 }, () => go()));
  assert.deepEqual([readFileSync(log, "utf8"), states(folder)], [`${A}KSEA\n`, ["A in_flight 10"]]);
  rmSync(folder, { recursive: true });
  writeFileSync(log, "");
  await Promise.all(Array.from({ length: 8 }, () => go()));
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").sort(), [`${A}KSEA`, `${B}KSEA`]);
}));

/** A world with real money in it: shops that take money once per call, and a process that can die between any two steps. */
function world(folder, dieAt) {
  const paid = new Map(); // what really moved
  const spent = new Map(); // by UTC day
  const problems = [];
  let step = 0;
  let now = START;
  let dead = false;
  const tick = () => {
    if (dead) throw new Error("dead");
    step += 1;
    if (step === dieAt) {
      dead = true;
      throw new Error("dead");
    }
  };
  const around = (fn) => async (x) => (tick(), await null, ((v) => (tick(), v))(fn(x)));
  const key = (x) => `${x.shop} ${x.station} ${x.local_date}`;
  const d = {
    pay: around((x) => {
      if (paid.has(key(x))) problems.push(`paid twice ${key(x)}`);
      if (!scoredHistory({ folder }).read().history.purchases.some((p) => key(p) === key(x) && p.state === "in_flight")) problems.push("paid before it was stored");
      paid.set(key(x), x.max_units);
      const day = Math.floor(now / DAY);
      spent.set(day, (spent.get(day) ?? 0) + x.max_units);
      return good(x.shop, x.station, x.local_date);
    }),
    settle: around((p) => (paid.has(key(p)) ? good(p.shop, p.station, p.local_date) : { ...UNKNOWN, state: "not_paid" })),
    anchor: around((sha256) => ({ sha256, anchored_at_ms: now })),
    observe: around(() => SCORED),
  };
  const store = () => {
    const s = scoredHistory({ folder });
    return { read: () => s.read(), add: (r) => (tick(), ((v) => (tick(), v))(s.add(r))) };
  };
  return {
    problems, spent, paid,
    steps: () => step,
    async at(ms) {
      now = ms;
      dead = false;
      return runScoredDay({ config: config({ day_budget_units: 20 }), store: store(), deps: d, nowMs: () => now });
    },
  };
}
const DAYS = 5;
async function live(folder, dieAt) {
  const w = world(folder, dieAt);
  let last;
  for (let t = START; t < START + DAYS * DAY; t += 6 * HOUR) last = await w.at(t);
  assert.deepEqual(w.problems, [], `died at ${dieAt}`);
  assert.ok([...w.spent.values()].every((n) => n <= 20), `died at ${dieAt}: over the budget`);
  assert.equal(last.ok, true, `died at ${dieAt}: ${JSON.stringify(last)}`);
  return { w, last, purchases: scoredHistory({ folder }).read().history.purchases };
}

test("run: a process that dies between any two steps pays nothing twice, and the next runs go on", async () => {
  let steps = 0;
  await inFolder(async (folder) => {
    const { w, last, purchases } = await live(folder, 0);
    steps = w.steps();
    assert.deepEqual([w.paid.size, purchases.length, last.summary.fixed, last.summary.before_start, last.summary.scored], [10, 10, 5, 5, 2]);
  })();
  assert.ok(steps > 60, String(steps));
  for (let dieAt = 1; dieAt <= steps; dieAt += 1) {
    await inFolder(async (folder) => {
      const { w, last, purchases } = await live(folder, dieAt);
      // A purchase can be lost when the process died before it paid. All the others go through to a forecast.
      assert.ok(w.paid.size >= 9 && last.summary.fixed >= 4 && last.summary.before_start === last.summary.fixed, `died at ${dieAt}: ${w.paid.size} ${JSON.stringify(last.summary)}`);
      assert.ok(purchases.every((p) => (w.paid.has(`${p.shop} ${p.station} ${p.local_date}`) ? p.state === "delivered" : p.state === "not_paid")), `died at ${dieAt}`);
    })();
  }
});

test("run: forty five days in a row reach a review that is stored once", inFolder(async (folder) => {
  const d = deps({ anchor: async (sha256) => ({ sha256, anchored_at_ms: START }), observe: async () => SCORED });
  const did = [];
  for (let day = 0; day < 45; day += 1) did.push(...(await run(folder, d, START + day * DAY + 10 * HOUR)).did.filter((x) => x.do === "review"));
  const { reviews } = scoredHistory({ folder }).read();
  assert.ok(reviews.length >= 1 && did.length === reviews.length, JSON.stringify(reviews));
  const pct = [50, ...reviews.map((r) => r.shares.find((s) => s.shop === A).pct)];
  assert.ok(reviews.length >= 2 && pct.every((v, i) => i === 0 || v < pct[i - 1]), `each review starts from the last shares: ${pct}`);
  const at = [START, ...reviews.map((r) => r.at_ms)];
  assert.ok(at.every((v, i) => i === 0 || v - at[i - 1] >= 7 * DAY), "a review waits seven days after the last one");
}));
