import assert from "node:assert/strict";
import test from "node:test";
import { nextShares, nextSharesMany, T_QUARTERS } from "../dist/scored-buyer/shares.js";

const WEEK = 7 * 86_400_000;
const names = ["a", "b", "c", "d", "e"];
const seeded = (seed) => (n) => ((seed = (seed * 48_271) % 2_147_483_647), seed % n);
/** One row per day, one error per shop. */
const daysOf = (rows) => rows.map((row, day) => ({ day, errors: Object.fromEntries(row.map((v, i) => [names[i], v])) }));
const repeat = (n, row) => Array.from({ length: n }, () => row);
const many = (pcts, rows, over = {}) => nextSharesMany({ shares: pcts.map((pct, i) => ({ shop: names[i], pct })), days: daysOf(rows), last_review_ms: 0, now_ms: WEEK, ...over });
const is = (r, reason, pcts, reviewed = true) => assert.deepEqual([r.ok, r.reason, r.shares?.map((s) => s.pct), r.reviewed], [true, reason, pcts, reviewed]);

test("two shops give the answer of nextShares, also when a day has no score", () => {
  const rnd = seeded(11);
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const rows = Array.from({ length: 10 + rnd(30) }, () => [rnd(9) === 0 ? null : rnd(21) + (i % 3) * 3, rnd(9) === 0 ? null : rnd(21)]);
    const a = rnd(11) * 10;
    const input = { shares: [{ shop: "a", pct: a }, { shop: "b", pct: 100 - a }], last_review_ms: 0, now_ms: WEEK - 1 + rnd(5) };
    const days = rows.flatMap(([x, y], day) => (x === null || y === null ? [] : [{ day, diff: x - y }]));
    const expected = nextShares({ ...input, shops: ["a", "b"], days });
    assert.deepEqual(nextSharesMany({ ...input, days: daysOf(rows) }), expected);
    seen.add(expected.reason);
  }
  assert.deepEqual([...seen].sort(), ["moved", "no_clear_difference", "not_enough_days", "share_floor", "too_soon"]);
});

/** The same rule with the textbook t. `near` is true when a pair sits on the bar or two pairs are about equal. */
function textbook(pcts, rows, q) {
  const pairs = [];
  let compared = false;
  let near = false;
  for (let i = 0; i < pcts.length; i += 1) for (let j = i + 1; j < pcts.length; j += 1) {
    const d = rows.filter((r) => r[i] !== null && r[j] !== null).map((r) => r[i] - r[j]);
    if (d.length < 14) continue;
    compared = true;
    const mean = d.reduce((x, y) => x + y, 0) / d.length;
    const sd = Math.sqrt(d.reduce((x, y) => x + (y - mean) ** 2, 0) / (d.length - 1));
    const t = Math.abs(mean) / (sd / Math.sqrt(d.length));
    near ||= Math.abs(t - q / 4) < 1e-6 || pairs.some((p) => Math.abs(p.t - t) < 1e-6);
    if (t > q / 4) pairs.push({ t, worse: mean > 0 ? i : j, better: mean > 0 ? j : i });
  }
  const move = pairs.sort((x, y) => y.t - x.t).find((p) => pcts[p.worse] >= 20);
  const after = pcts.map((v, i) => v + (i === move?.better ? 10 : 0) - (i === move?.worse ? 10 : 0));
  return { near, after, reason: move ? "moved" : !compared ? "not_enough_days" : pairs.length ? "share_floor" : "no_clear_difference" };
}

test("three to five shops follow the textbook t, on the days each pair shares", () => {
  const rnd = seeded(23);
  const seen = {};
  let skipped = 0;
  for (let i = 0; i < 900; i += 1) {
    const count = 3 + (i % 3);
    const bias = Array.from({ length: count }, () => rnd(4) * 4);
    const rows = Array.from({ length: 12 + rnd(30) }, () => bias.map((b) => (rnd(8) === 0 ? null : b + rnd(21))));
    const pcts = Array.from({ length: count }, () => 10);
    for (let left = 10 - count; left > 0; left -= 1) pcts[rnd(count)] += 10;
    const want = textbook(pcts, rows, T_QUARTERS[count]);
    if (want.near) { skipped += 1; continue; }
    const r = many(pcts, rows);
    is(r, want.reason, want.after, want.reason !== "not_enough_days");
    assert.equal(r.shares.reduce((x, s) => x + s.pct, 0), 100);
    assert.ok(r.shares.every((s) => s.pct >= 10));
    seen[want.reason] = (seen[want.reason] ?? 0) + 1;
  }
  assert.ok(skipped < 30, `${skipped} skipped`);
  for (const reason of ["moved", "no_clear_difference", "not_enough_days", "share_floor"]) assert.ok(seen[reason] >= 20, `${reason} ${seen[reason]}`);
});

test("the bar rises with the number of shops", () => {
  assert.deepEqual(T_QUARTERS, { 3: 14, 4: 16, 5: 18 });
  assert.ok(Object.isFrozen(T_QUARTERS));
  const sheet = { shares: [["a", 40], ["b", 30], ["c", 30]].map(([shop, pct]) => ({ shop, pct })), days: [], last_review_ms: 0, now_ms: 7 * 86_400_000 };
  for (const bar of [0, -1, 1.5, Number.NaN]) assert.deepEqual(nextSharesMany(sheet, bar), { ok: false, problems: ["bar_invalid"] });
  // 16 days that alternate 50 - half and 50 + half. n = 16 and the mean is 50.
  const at = (sd) => Array.from({ length: 16 }, (_, i) => 50 + (i % 2 ? 1 : -1) * sd);
  const t = (half) => 50 / ((half * Math.sqrt(16 / 15)) / 4);
  for (const [count, above, below] of [[3, 55, 56], [4, 48, 49], [5, 43, 44]]) {
    assert.ok(t(above) > T_QUARTERS[count] / 4 && t(below) < T_QUARTERS[count] / 4);
    const even = count === 3 ? [40, 30, 30] : count === 4 ? [40, 20, 20, 20] : [20, 20, 20, 20, 20];
    // The other shops have no score, so only the first pair can be compared.
    const rows = (half) => at(half).map((v) => [v, 0, ...even.slice(2).map(() => null)]);
    is(many(even, rows(above)), "moved", [even[0] - 10, even[1] + 10, ...even.slice(2)]);
    is(many(even, rows(below)), "no_clear_difference", even);
  }
});

test("a shop with no scores does not stop the others, and a null is not a zero", () => {
  is(many([40, 30, 30], repeat(14, [20, 0, null])), "moved", [30, 40, 30]);
  is(many([40, 30, 30], [...repeat(13, [20, 0, null]), [null, 0, null]]), "not_enough_days", [40, 30, 30], false);
  is(many([40, 30, 30], [...repeat(14, [20, 0, null]), ...repeat(10, [null, 40, null])]), "moved", [30, 40, 30]);
});

test("one pair moves per review, a tie goes to the first name and a shop under the floor is passed over", () => {
  is(many([30, 20, 30, 20], repeat(14, [20, 0, 20, 0])), "moved", [20, 30, 30, 20]);
  is(many([10, 20, 50, 20], repeat(14, [20, 0, 20, 0])), "moved", [10, 30, 40, 20]);
  is(many([10, 40, 10, 40], repeat(14, [20, 0, 20, 0])), "share_floor", [10, 40, 10, 40]);
  is(many([19, 41, 40], repeat(14, [20, 0, 0])), "share_floor", [19, 41, 40]);
  is(many([40, 30, 30], repeat(14, [5, 5, 5])), "no_clear_difference", [40, 30, 30]);
});

test("reviews are 7 days apart", () => {
  is(many([40, 30, 30], repeat(14, [20, 0, 0]), { now_ms: WEEK - 1 }), "too_soon", [40, 30, 30], false);
});

test("input that cannot be read is refused", () => {
  const no = (problem, r) => assert.deepEqual(r, { ok: false, problems: [problem] });
  const rows = repeat(14, [20, 0, 0]);
  const P = [40, 30, 30];
  const good = daysOf(rows);
  no("shares_invalid", nextSharesMany(null));
  no("shares_invalid", nextSharesMany({ days: good, last_review_ms: 0, now_ms: WEEK }));
  no("shares_sum_invalid", many([40, 30, 20], rows));
  for (const days of [undefined, [null], [{ day: 0 }], [{ day: 0, errors: { a: 1, b: 1 } }], [{ day: 0, errors: { a: 1, b: 1, d: 1 } }], [{ day: 0, errors: { a: 1, b: 1, c: 1, d: 1 } }],
    [{ day: 0, errors: { a: 1, b: 1, c: 1.5 } }], [{ day: 0, errors: { a: 1, b: 1, c: undefined } }], [{ day: 0.5, errors: { a: 1, b: 1, c: 1 } }], new Array(3)]) no("days_invalid", many(P, rows, { days }));
  no("days_duplicate", many(P, rows, { days: [good[0], good[0]] }));
  no("days_not_ascending", many(P, rows, { days: [good[1], good[0]] }));
  no("time_invalid", many(P, rows, { now_ms: 0.5 }));
  no("now_before_last_review", many(P, rows, { last_review_ms: WEEK + 1 }));
});
