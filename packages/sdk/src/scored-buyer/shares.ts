import { isObject, isValidSafeInt } from "./forecast.js";
import type { DayDiff, ManyDay, NextSharesResult, ShareEntry } from "./types.js";

const MS_7D = 7 * 86_400_000;
const MIN_DAYS = 14;
const MOVE_PCT = 10;
const FLOOR_PCT = 20;

function compareUtf16(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const d = a.charCodeAt(i) - b.charCodeAt(i);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function validateShares(shares: readonly ShareEntry[]): string[] {
  if (!Array.isArray(shares) || ![...shares].every(isObject)) return ["shares_invalid"];
  const problems: string[] = [];
  const push = (c: string): void => {
    if (!problems.includes(c)) problems.push(c);
  };

  if (shares.length < 2 || shares.length > 5) push("shares_count_invalid");

  const shops = shares.map((s) => s.shop);
  for (const s of shares) {
    if (typeof s.shop !== "string" || s.shop === "") push("shop_invalid");
    if (!isValidSafeInt(s.pct, 0, 100)) push("pct_invalid");
  }

  const sortedShops = [...shops].sort(compareUtf16);
  for (let i = 1; i < sortedShops.length; i += 1) {
    if (sortedShops[i] === sortedShops[i - 1]) push("shop_duplicate");
  }

  const total = shares.reduce((a, s) => a + s.pct, 0);
  if (total !== 100) push("shares_sum_invalid");

  return problems;
}

function validateDays(days: readonly DayDiff[]): string[] {
  const problems: string[] = [];
  const push = (c: string): void => {
    if (!problems.includes(c)) problems.push(c);
  };
  if (!Array.isArray(days) || ![...days].every(isObject)) return ["days_invalid"];
  for (const d of days) {
    if (!isValidSafeInt(d.day) || !isValidSafeInt(d.diff)) push("days_invalid");
  }
  for (let i = 1; i < days.length; i += 1) {
    if (days[i]!.day < days[i - 1]!.day) push("days_not_ascending");
    if (days[i]!.day === days[i - 1]!.day) push("days_duplicate");
  }
  return problems;
}

export function nextShares(input: {
  shares: readonly ShareEntry[];
  /** From pairedDays. diff is the error of shops[0] minus the error of shops[1]. */
  shops: readonly [string, string];
  days: readonly DayDiff[];
  last_review_ms: number;
  now_ms: number;
}): NextSharesResult {
  if (!isObject(input) || !Array.isArray(input.shops) || input.shops.length !== 2) {
    return { ok: false, problems: ["shops_do_not_match_shares"] };
  }
  const shareProblems = validateShares(input.shares);
  const dayProblems = validateDays(input.days);
  if (shareProblems.length > 0 || dayProblems.length > 0) {
    return { ok: false, problems: [...shareProblems, ...dayProblems] };
  }

  if (!isValidSafeInt(input.now_ms) || !isValidSafeInt(input.last_review_ms)) {
    return { ok: false, problems: ["time_invalid"] };
  }

  if (input.now_ms < input.last_review_ms) {
    return { ok: false, problems: ["now_before_last_review"] };
  }

  const base = input.shares.map((s) => ({ shop: s.shop, pct: s.pct }));

  if (input.shares.length >= 3) {
    return { ok: true, shares: base, reason: "too_many_shops", reviewed: false };
  }

  const [shopA, shopB] = input.shops;
  if (shopA === shopB || !input.shares.some((s) => s.shop === shopA) || !input.shares.some((s) => s.shop === shopB)) {
    return { ok: false, problems: ["shops_do_not_match_shares"] };
  }

  if (input.now_ms - input.last_review_ms < MS_7D) {
    return { ok: true, shares: base, reason: "too_soon", reviewed: false };
  }

  if (input.days.length < MIN_DAYS) {
    return { ok: true, shares: base, reason: "not_enough_days", reviewed: false };
  }

  const n = BigInt(input.days.length);
  let s1 = 0n;
  let s2 = 0n;
  for (const d of input.days) {
    const diff = BigInt(d.diff);
    s1 += diff;
    s2 += diff * diff;
  }

  const lhs = (4n * n + 21n) * s1 * s1;
  const rhs = 25n * n * s2;
  if (lhs <= rhs) {
    return { ok: true, shares: base, reason: "no_clear_difference", reviewed: true };
  }

  const worseIsA = s1 > 0n;
  const worseShop = worseIsA ? shopA : shopB;
  const betterShop = worseIsA ? shopB : shopA;
  const worseEntry = input.shares.find((s) => s.shop === worseShop)!;
  if (worseEntry.pct < FLOOR_PCT) {
    return { ok: true, shares: base, reason: "share_floor", reviewed: true };
  }

  const moved = base.map((s) => {
    if (s.shop === worseShop) return { shop: s.shop, pct: s.pct - MOVE_PCT };
    if (s.shop === betterShop) return { shop: s.shop, pct: s.pct + MOVE_PCT };
    return { shop: s.shop, pct: s.pct };
  });

  return { ok: true, shares: moved, reason: "moved", reviewed: true };
}

/** The bar for t, in quarters, by the number of shops. Chosen with scripts/simulate-shares.mjs. */
export const T_QUARTERS: Readonly<Record<number, number>> = Object.freeze({ 3: 14, 4: 16, 5: 18 });

type Pair = { worse: string; better: string; n: bigint; square: bigint; spread: bigint };

/** t squared is (n - 1) * square / spread. A spread of zero means the same difference every day. */
const higherT = (a: Pair, b: Pair): number => {
  const left = (a.n - 1n) * a.square * b.spread;
  const right = (b.n - 1n) * b.square * a.spread;
  return left > right ? -1 : left < right ? 1 : 0;
};

/**
 * `nextShares` for 2 to 5 shops. Each pair is compared on the days that both have a score, and at most one pair moves per review.
 * Two shops follow the two-shop rule exactly.
 */
export function nextSharesMany(
  input: { shares: readonly ShareEntry[]; days: readonly ManyDay[]; last_review_ms: number; now_ms: number },
  tQuarters?: number,
): NextSharesResult {
  if (!isObject(input)) return { ok: false, problems: ["shares_invalid"] };
  const problems = validateShares(input.shares);
  if (problems.length > 0) return { ok: false, problems };
  const { shares, days, last_review_ms, now_ms } = input;
  const shops = shares.map((s) => s.shop).sort(compareUtf16);
  const readable = Array.isArray(days) && [...(days as readonly ManyDay[])].every((d) => isObject(d) && isObject(d.errors) && Object.keys(d.errors).length === shops.length
    && shops.every((shop) => Object.hasOwn(d.errors, shop) && (d.errors[shop] === null || isValidSafeInt(d.errors[shop]))));
  if (!readable) return { ok: false, problems: ["days_invalid"] };
  const dayProblems = validateDays(days.map((d) => ({ day: d.day, diff: 0 })));
  if (dayProblems.length > 0) return { ok: false, problems: dayProblems };

  const both = (a: string, b: string): DayDiff[] => days.flatMap((d) => {
    const [x, y] = [d.errors[a], d.errors[b]];
    return typeof x === "number" && typeof y === "number" ? [{ day: d.day, diff: x - y }] : [];
  });
  if (shops.length === 2) return nextShares({ shares, shops: [shops[0]!, shops[1]!], days: both(shops[0]!, shops[1]!), last_review_ms, now_ms });

  if (!isValidSafeInt(now_ms) || !isValidSafeInt(last_review_ms)) return { ok: false, problems: ["time_invalid"] };
  if (now_ms < last_review_ms) return { ok: false, problems: ["now_before_last_review"] };
  const base = shares.map((s) => ({ shop: s.shop, pct: s.pct }));
  if (now_ms - last_review_ms < MS_7D) return { ok: true, shares: base, reason: "too_soon", reviewed: false };

  const bar = tQuarters ?? T_QUARTERS[shops.length]!;
  if (!isValidSafeInt(bar, 1)) return { ok: false, problems: ["bar_invalid"] };
  const q2 = BigInt(bar) ** 2n;
  let compared = false;
  const clear: Pair[] = [];
  // Pairs are listed in name order and the sort is stable, so a tie goes to the first name.
  for (const [i, a] of shops.entries()) {
    for (const b of shops.slice(i + 1)) {
      const diffs = both(a, b).map((d) => BigInt(d.diff));
      if (diffs.length < MIN_DAYS) continue;
      compared = true;
      const n = BigInt(diffs.length);
      const s1 = diffs.reduce((x, d) => x + d, 0n);
      const s2 = diffs.reduce((x, d) => x + d * d, 0n);
      // t > q / 4, without a division. With q = 10 this is the line that nextShares uses.
      if ((16n * (n - 1n) + q2) * s1 * s1 <= q2 * n * s2) continue;
      clear.push({ worse: s1 > 0n ? a : b, better: s1 > 0n ? b : a, n, square: s1 * s1, spread: n * s2 - s1 * s1 });
    }
  }
  if (!compared) return { ok: true, shares: base, reason: "not_enough_days", reviewed: false };
  if (clear.length === 0) return { ok: true, shares: base, reason: "no_clear_difference", reviewed: true };
  const move = clear.sort(higherT).find((p) => base.find((s) => s.shop === p.worse)!.pct >= FLOOR_PCT);
  if (!move) return { ok: true, shares: base, reason: "share_floor", reviewed: true };
  const change = (shop: string): number => (shop === move.worse ? -MOVE_PCT : shop === move.better ? MOVE_PCT : 0);
  return { ok: true, shares: base.map((s) => ({ shop: s.shop, pct: s.pct + change(s.shop) })), reason: "moved", reviewed: true };
}
