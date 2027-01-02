import { normalizeFindBuySource } from "../find-buy-job.js";
import { ROLE_NAME_RE, utcDayId } from "../roles-config.js";
import { forecastSha256, isObject, isValidSafeInt, parseForecast, proofOf } from "./forecast.js";
import { kindOf, type Kind } from "./kind.js";
import { pairedDays } from "./paired.js";
import { scoreForecast } from "./score.js";
import { nextShares } from "./shares.js";
import type { AnswerResult, Forecast, ProofAnchor, ShareEntry } from "./types.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const STATES: readonly unknown[] = ["in_flight", "delivered", "not_delivered", "not_paid", "unknown"];
const OPEN: readonly unknown[] = ["in_flight", "unknown"];
const UNSCORED: readonly unknown[] = ["too_late", "conflict", "gap"];

export type DayPurchase = {
  shop: string; station: string; local_date: string; at_ms: number;
  state: "in_flight" | "delivered" | "not_delivered" | "not_paid" | "unknown";
  /** The amount that was signed for, also while the outcome is open. 0 when nothing was paid. */
  paid_units: number;
  receipt_sha256: string | null;
  read: { value_dc: number; period_start_ms: number; period_end_ms: number } | null;
};
export type DayConfig = {
  role: string; shops: readonly [string, string]; stations: readonly string[]; price_cap_units: number; day_budget_units: number;
  started_ms: number; shares: readonly ShareEntry[]; last_review_ms: number;
};
export type DayHistory = {
  purchases: readonly DayPurchase[];
  forecasts: readonly { forecast: Forecast; anchor: ProofAnchor | null }[];
  observations: readonly { station: string; local_date: string; answer: AnswerResult }[];
};
export type DayAction =
  | { do: "buy"; shop: string; station: string; local_date: string; max_units: number }
  | { do: "fix"; forecast: Forecast }
  | { do: "anchor"; sha256: string }
  | { do: "observe"; station: string; local_date: string; from_ms: number; to_ms: number }
  | { do: "review"; shares: ShareEntry[]; reason: string };
export type DaySummary = {
  /** City days that were asked about. */
  asked: number;
  fixed: number;
  before_start: number;
  scored: number;
  unscored: { reason: string; n: number }[];
  /** `mean_dc` is in tenths of a degree, rounded to one decimal. Null when nothing was scored. */
  error_by_shop: { shop: string; n: number; mean_dc: number | null }[];
  usable_days: number;
  needed_days: 14;
};
export type DayPlan = { ok: true; actions: DayAction[]; summary: DaySummary } | { ok: false; problems: string[] };

class Bad extends Error {}
function must(ok: unknown, problem: string): asserts ok {
  if (!ok) throw new Bad(problem);
}
/** `v` has exactly these fields. */
const has = (v: unknown, ...keys: string[]): boolean => isObject(v) && Object.keys(v).sort().join() === keys.sort().join();
const shopOk = (v: unknown): v is string => {
  const n = typeof v === "string" && v.startsWith("https://") ? normalizeFindBuySource({ url: v }) : null;
  return n?.kind === "url" && n.value === v;
};

/** Finding local midnight is slow, and a window never changes. */
const windows = new Map<string, { start_ms: number; end_ms: number } | null>();
function windowOf(station: string, date: string): { start_ms: number; end_ms: number } {
  const key = `${station} ${date}`;
  let w = windows.get(key);
  if (w === undefined) {
    w = typeof date === "string" ? (kindOf(station)?.window(station, date) ?? null) : null;
    if (windows.size > 2_000) windows.clear();
    windows.set(key, w);
  }
  must(w, "station_or_date_invalid");
  return w;
}
/** The local date a window starts on. */
const dateOf = (station: string, start_ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: kindOf(station)!.timeZone(station)! }).format(start_ms);
const byKey = <T>(key: (v: T) => string) => (a: T, b: T): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
const questionKey = (station: string, w: { start_ms: number; end_ms: number }): string => `${station} ${w.start_ms} ${w.end_ms}`;

/** How much of a budget each shop may get in one day. Rounded down, and what is left over goes to nobody. */
export function shopDayCaps(input: { shares: readonly ShareEntry[]; budget_units: number }): { ok: true; caps: { shop: string; units: number }[] } | { ok: false; problems: string[] } {
  try {
    const { shares, budget_units } = input;
    must(isValidSafeInt(budget_units, 0), "budget_invalid");
    checkShares(shares);
    return { ok: true, caps: shares.map((s) => ({ shop: s.shop, units: Number((BigInt(s.pct) * BigInt(budget_units)) / 100n) })) };
  } catch (e) {
    return { ok: false, problems: [e instanceof Bad ? e.message : "input_invalid"] };
  }
}
function checkShares(shares: readonly ShareEntry[]): void {
  must(Array.isArray(shares) && shares.length === 2 && shares.every((s) => has(s, "shop", "pct") && shopOk(s.shop) && isValidSafeInt(s.pct, 0, 100)), "shares_invalid");
  must(shares[0].shop !== shares[1].shop && shares[0].pct + shares[1].pct === 100, "shares_invalid");
}

/** Throws when this purchase could not be part of a history. */
export function checkPurchase(p: DayPurchase, nowMs: number): void {
  must(has(p, "shop", "station", "local_date", "at_ms", "state", "paid_units", "receipt_sha256", "read") && shopOk(p.shop), "purchase_invalid");
  windowOf(p.station, p.local_date);
  must(isValidSafeInt(p.at_ms, 0, nowMs) && STATES.includes(p.state) && isValidSafeInt(p.paid_units, 0) && (p.state === "not_paid") === (p.paid_units === 0), "purchase_invalid");
  must(p.receipt_sha256 === null || (typeof p.receipt_sha256 === "string" && /^[0-9a-f]{64}$/.test(p.receipt_sha256)), "purchase_invalid");
  must(p.read === null || (p.state === "delivered" && p.receipt_sha256 !== null && has(p.read, "value_dc", "period_start_ms", "period_end_ms") && Object.values(p.read).every((n) => isValidSafeInt(n))), "purchase_invalid");
}
/** Throws when this answer could not be part of a history. */
export function checkAnswer(a: AnswerResult): void {
  must(has(a, "status") ? a.status === "pending" || a.status === "incomplete"
    : has(a, "status", "reason") ? a.status === "unscored" && UNSCORED.includes(a.reason)
      : has(a, "status", "value_dc", "rows_sha256", "rows_count", "fetched_at_ms") && a.status === "scored" && isValidSafeInt(a.value_dc), "observation_invalid");
}

function check(c: DayConfig, h: DayHistory, nowMs: number): void {
  must(has(c, "role", "shops", "stations", "price_cap_units", "day_budget_units", "started_ms", "shares", "last_review_ms"), "config_fields");
  must(typeof c.role === "string" && ROLE_NAME_RE.test(c.role), "role_invalid");
  must(Array.isArray(c.shops) && c.shops.length === 2 && c.shops.every(shopOk) && c.shops[0] !== c.shops[1], "shops_invalid");
  must(Array.isArray(c.stations) && c.stations.length >= 1 && c.stations.length <= 5 && new Set(c.stations).size === c.stations.length && c.stations.every((s) => kindOf(s)?.timeZone(s)), "stations_invalid");
  const kind = kindOf(c.stations[0]);
  must(c.stations.every((s) => kindOf(s) === kind), "stations_of_two_kinds");
  must(isValidSafeInt(c.price_cap_units, 1) && isValidSafeInt(c.day_budget_units, 1), "budget_invalid");
  must(isValidSafeInt(c.started_ms, 0) && isValidSafeInt(c.last_review_ms, 0) && isValidSafeInt(nowMs, c.started_ms), "time_invalid");
  checkShares(c.shares);
  must(c.shops.every((shop) => c.shares.some((s) => s.shop === shop)), "shares_invalid");

  must(has(h, "purchases", "forecasts", "observations") && Array.isArray(h.purchases) && Array.isArray(h.forecasts) && Array.isArray(h.observations), "history_fields");
  const seen = new Set<string>();
  const once = (key: string, problem: string): void => {
    must(!seen.has(key), problem);
    seen.add(key);
  };
  // One folder holds one kind, because the prices, the days and the shares of two kinds have nothing to do with each other.
  const same = (subject: unknown): void => must(kindOf(subject) === kind || kindOf(subject) === null, "history_of_another_kind");
  for (const p of h.purchases) {
    same(p?.station);
    checkPurchase(p, nowMs);
    once(`p ${p.shop} ${p.station} ${p.local_date}`, "purchase_duplicate");
  }
  for (const f of h.forecasts) {
    must(has(f, "forecast", "anchor") && parseForecast(f.forecast).ok, "forecast_invalid");
    same(f.forecast.question.station);
    must(proofOf(f.forecast, f.anchor).ok, "anchor_invalid");
    once(`f ${questionKey(f.forecast.question.station, f.forecast.question)}`, "forecast_duplicate");
  }
  for (const o of h.observations) {
    must(has(o, "station", "local_date", "answer"), "observation_invalid");
    same(o.station);
    windowOf(o.station, o.local_date);
    checkAnswer(o.answer);
    once(`o ${o.station} ${o.local_date}`, "observation_duplicate");
  }
}

/**
 * What a forecast buyer does now: buy, fix, anchor, observe and review, in this order. Pure, and worked out
 * from the whole history each time. The caller stores a purchase as `in_flight` before it pays.
 *
 * On UTC day D it asks both shops for a later day (`target` of the kind, D+2 for weather), so the record is anchored before that day starts.
 * These purchases do not follow the shares: both shops are needed to compare them. The shares only cap what the
 * role may spend on other forecasts (`shopDayCaps`).
 */
export function nextDayActions(input: { config: DayConfig; history: DayHistory }, clock: { nowMs: number }): DayPlan {
  try {
    check(input.config, input.history, clock.nowMs);
    return plan(input.config, input.history, clock.nowMs);
  } catch (e) {
    return { ok: false, problems: [e instanceof Bad ? e.message : "input_invalid"] };
  }
}

function plan(c: DayConfig, h: DayHistory, nowMs: number): DayPlan {
  const actions: DayAction[] = [];
  const today = utcDayId(nowMs);
  const kind: Kind = kindOf(c.stations[0])!;
  const target = kind.target(nowMs);
  const find = (shop: string, station: string, date: string) => h.purchases.find((p) => p.shop === shop && p.station === station && p.local_date === date);

  const todays = h.purchases.filter((p) => utcDayId(p.at_ms) === today);
  let left = c.day_budget_units - todays.reduce((n, p) => n + p.paid_units, 0);
  const blocked = todays.some((p) => c.shops.includes(p.shop) && OPEN.includes(p.state));
  for (const station of blocked ? [] : c.stations) {
    // One shop is missing when the last run stopped between the two. It is bought, so the other one was not for nothing.
    const missing = c.shops.filter((shop) => !find(shop, station, target));
    const cost = missing.length * c.price_cap_units;
    if (cost > left) break;
    left -= cost;
    for (const shop of missing) actions.push({ do: "buy", shop, station, local_date: target, max_units: c.price_cap_units });
  }

  const fixed = new Set(h.forecasts.map((f) => questionKey(f.forecast.question.station, f.forecast.question)));
  const cityDays = new Map(h.purchases.map((p) => [`${p.station} ${p.local_date}`, { station: p.station, local_date: p.local_date }]));
  for (const { station, local_date } of [...cityDays.values()].sort(byKey((d) => `${d.local_date} ${d.station}`))) {
    const w = windowOf(station, local_date);
    if (nowMs >= w.start_ms || fixed.has(questionKey(station, w))) continue;
    const picks = c.shops.flatMap((shop) => {
      const p = find(shop, station, local_date);
      const same = p?.read?.period_start_ms === w.start_ms && p.read.period_end_ms === w.end_ms;
      return p?.read && p.receipt_sha256 && same ? [{ shop, ...p.read, receipt_sha256: p.receipt_sha256 }] : [];
    });
    if (picks.length !== 2) continue;
    picks.sort((a, b) => (a.shop < b.shop ? -1 : 1));
    const made = parseForecast({
      v: 1, role: c.role, question: { kind: kind.name, station, ...w }, picks, rule: "abs-error-1", answer_source: kind.answer_source, made_at_ms: nowMs,
    });
    // A value outside the allowed range makes no forecast.
    if (made.ok) actions.push({ do: "fix", forecast: made.forecast });
  }

  const answers = new Map(h.observations.map((o) => [questionKey(o.station, windowOf(o.station, o.local_date)), o.answer]));
  const rows = h.forecasts.map(({ forecast, anchor }) => ({
    forecast,
    proof: proofOf(forecast, anchor),
    answer: answers.get(questionKey(forecast.question.station, forecast.question)) ?? ({ status: "pending" } as const),
    anchored: anchor !== null,
    local_date: dateOf(forecast.question.station, forecast.question.start_ms),
  })).sort(byKey((r) => `${r.local_date} ${questionKey(r.forecast.question.station, r.forecast.question)}`));
  for (const r of rows) {
    if (!r.anchored && nowMs < r.forecast.question.start_ms) actions.push({ do: "anchor", sha256: forecastSha256(r.forecast) });
  }
  for (const { forecast: { question: q }, answer, local_date } of rows) {
    const open = answer.status === "pending" || answer.status === "incomplete";
    // Only a whole local day has an answer to ask for.
    const whole = questionKey(q.station, windowOf(q.station, local_date)) === questionKey(q.station, q);
    if (open && whole && nowMs >= q.end_ms + 3 * HOUR && nowMs <= q.start_ms + 6 * DAY) actions.push({ do: "observe", station: q.station, local_date, from_ms: q.start_ms, to_ms: q.end_ms });
  }

  const counted = rows.filter((r) => r.proof.ok && r.proof.kind === "before_start");
  const paired = pairedDays({ shops: c.shops, stations: c.stations, forecasts: counted });
  must(paired.ok, "forecasts_do_not_pair");
  const review = nextShares({ shares: c.shares, shops: paired.shops, days: paired.days, last_review_ms: c.last_review_ms, now_ms: nowMs });
  must(review.ok, "review_invalid");
  if (review.reviewed) actions.push({ do: "review", shares: review.shares, reason: review.reason });

  const errors = counted.flatMap((r) => scoreForecast(r.forecast, r.answer, null).picks);
  return {
    ok: true,
    actions,
    summary: {
      asked: cityDays.size,
      fixed: rows.length,
      before_start: counted.length,
      scored: counted.filter((r) => r.answer.status === "scored").length,
      unscored: ["too_late", "conflict", "gap"]
        .map((reason) => ({ reason, n: counted.filter((r) => r.answer.status === "unscored" && r.answer.reason === reason).length }))
        .filter((u) => u.n > 0),
      error_by_shop: c.shops.map((shop) => {
        const mine = errors.flatMap((e) => (e.shop === shop && e.error_dc !== null ? [e.error_dc] : []));
        return { shop, n: mine.length, mean_dc: mine.length ? Math.round((mine.reduce((a, b) => a + b, 0) / mine.length) * 10) / 10 : null };
      }),
      usable_days: paired.days.length,
      needed_days: 14,
    },
  };
}
