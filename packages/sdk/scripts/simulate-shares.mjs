/**
 * Chooses T_QUARTERS in src/scored-buyer/shares.ts. Seeded, no network. Usage: node scripts/simulate-shares.mjs [trials]
 * One trial is 56 days with a review every 7 days over all days so far. The daily error has a deviation of 1.5 degrees and follows the day before by `rho`.
 */
import { nextSharesMany } from "../dist/scored-buyer/shares.js";

const TRIALS = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(TRIALS) || TRIALS < 1) throw new Error("trials must be a whole number above 0");
const WEEK = 7 * 86_400_000;
const RHOS = [0, 0.3, 0.5];

function random(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

function series(normal, count, rho, badBy) {
  const last = Array.from({ length: count }, normal);
  return Array.from({ length: 56 }, (_, day) => ({
    day,
    errors: Object.fromEntries(last.map((_z, i) => {
      last[i] = rho * last[i] + Math.sqrt(1 - rho * rho) * normal();
      return [`shop${i}`, Math.round(15 * last[i]) + (i === 0 ? badBy : 0)];
    })),
  }));
}

/** Share of trials with any move when all shops are equal, or with a lower share for shop0 when it is 1.0 degree worse. */
function rate(count, rho, badBy, tQuarters) {
  const normal = random(1223);
  const even = Math.floor(100 / count);
  const start = Array.from({ length: count }, (_, i) => ({ shop: `shop${i}`, pct: i === 0 ? 100 - even * (count - 1) : even }));
  let hits = 0;
  for (let n = 0; n < TRIALS; n += 1) {
    const days = series(normal, count, rho, badBy);
    let shares = start;
    let moved = false;
    for (let week = 1; week <= 8; week += 1) {
      const r = nextSharesMany({ shares, days: days.slice(0, week * 7), last_review_ms: (week - 1) * WEEK, now_ms: week * WEEK }, tQuarters);
      if (!r.ok) throw new Error(r.problems.join());
      moved ||= r.reason === "moved";
      shares = r.shares;
    }
    if (badBy === 0 ? moved : shares[0].pct < start[0].pct) hits += 1;
  }
  return hits / TRIALS;
}

const cap = RHOS.map((rho) => rate(2, rho, 0));
const show = (rates) => rates.map((r) => r.toFixed(3)).join(" | ");
console.log("| shops | t | equal shops, any move: rho 0 | 0.3 | 0.5 | one worse shop, share went down: rho 0 | 0.3 | 0.5 |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
console.log(`| 2 | 2.5 | ${show(cap)} | ${show(RHOS.map((rho) => rate(2, rho, 10)))} |`);
for (const count of [3, 4, 5]) {
  let q = 10;
  let equal = RHOS.map((rho) => rate(count, rho, 0, q));
  while (equal.some((r, i) => r > cap[i])) {
    q += 1;
    equal = RHOS.map((rho) => rate(count, rho, 0, q));
  }
  console.log(`| ${count} | ${q / 4} | ${show(equal)} | ${show(RHOS.map((rho) => rate(count, rho, 10, q)))} |`);
}
