import { isObject, isValidSafeInt } from "./forecast.js";
import type { DayDiff, NextSharesResult, ShareEntry } from "./types.js";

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
