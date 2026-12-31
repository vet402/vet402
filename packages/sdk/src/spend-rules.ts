/**
 * Local spend rules. A pure function: the rules, the one payment about to
 * happen, the payments already recorded on this machine, and the clock.
 * Nothing here talks to vet402, holds a key, or moves money.
 *
 * The order is fixed (the first hit wins):
 *   invalid_rules → rules_expired → host_not_allowed → deny_pay_to → max_per_tx → require_allow →
 *   min_delivery_rate → payee_max_per_day → payee_max_count_per_hour →
 *   host_max_per_day → host_max_count_per_hour → resource_max_per_day →
 *   resource_max_count_per_hour → max_per_day → max_count_per_hour.
 *
 * A field that is absent is not applied. A day is the last 24 hours and an
 * hour is the last 60 minutes, both measured back from `nowMs`. A total that
 * lands on the limit passes; a total past it refuses. `payTo` is compared
 * without regard to case. Money is compared in micro-dollars so a value that
 * is exact in decimal is exact here too.
 */

export const SPEND_RULE_REFUSALS = [
  "invalid_rules",
  "rules_expired",
  "host_not_allowed",
  "deny_pay_to",
  "max_per_tx",
  "require_allow",
  "min_delivery_rate",
  "payee_max_per_day",
  "payee_max_count_per_hour",
  "host_max_per_day",
  "host_max_count_per_hour",
  "resource_max_per_day",
  "resource_max_count_per_hour",
  "max_per_day",
  "max_count_per_hour",
] as const;

export type SpendRuleRefusal = (typeof SPEND_RULE_REFUSALS)[number];

/** Limits the caller wrote down. Every field is optional; an absent field is not applied. */
export type SpendRules = {
  /** Refuse when this payment's USD amount is above the cap. The cap itself passes. */
  maxPerTxUsd?: number;
  /** Refuse when the last 24 hours, including this payment, would go above this USD total. */
  maxPerDayUsd?: number;
  /** Refuse when this payment would make the last 60 minutes more than this many payments. */
  maxCountPerHour?: number;
  /** Same two caps, counted only for the payee whose address matches the key (any case). */
  perPayee?: Record<string, { maxPerDayUsd?: number; maxCountPerHour?: number }>;
  /** Same two caps, counted only for matching `intent.host` (hostname, any case). */
  perHost?: Record<string, { maxPerDayUsd?: number; maxCountPerHour?: number }>;
  /** Same two caps, counted only for matching `intent.resourceId` (exact string). */
  perResourceId?: Record<string, { maxPerDayUsd?: number; maxCountPerHour?: number }>;
  /** Payees that are never paid. Compared without regard to case. */
  denyPayTo?: string[];
  /**
   * When set, only payments whose `intent.host` matches an entry may proceed. Absent means no host allow-list.
   * An empty array refuses every host. Entries are exact hostnames or a prefix wildcard `*.example.com`.
   */
  allowHosts?: string[];
  /** When true, the payment needs vet402's recommendation to be exactly `ALLOW`. */
  requireAllow?: boolean;
  /** When set, `deliveryRate` must be a number and at least this (0–1, and this value itself passes). */
  minDeliveryRate?: number;
  /** ISO-8601 instant. At and after this instant the rules refuse with `rules_expired`. */
  expiresAt?: string;
};

/** The one payment under consideration. `recommendation` and `deliveryRate` come from vet402. */
export type SpendIntent = {
  payTo: string;
  host: string;
  resourceId: string;
  amountUsd: number;
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  deliveryRate: number | null;
};

/** One payment already made, as recorded on this machine. `at` is unix milliseconds. */
export type SpendRecord = {
  payTo: string;
  host: string;
  resourceId: string;
  amountUsd: number;
  at: number;
};

export type SpendRuleDecision = {
  allow: boolean;
  /** The first rule that refused, or null when the payment may proceed. */
  refusedBy: SpendRuleRefusal | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MICROS_PER_USD = 1_000_000;

type PayeeCaps = { maxPerDayUsd?: number; maxCountPerHour?: number };

/** Tighter per-host or per-payee caps when the rules file lists the same host more than once. */
function mergePayeeCaps(a: PayeeCaps, b: PayeeCaps): PayeeCaps {
  const out: PayeeCaps = {};
  if (a.maxPerDayUsd !== undefined || b.maxPerDayUsd !== undefined) {
    out.maxPerDayUsd = Math.min(a.maxPerDayUsd ?? Infinity, b.maxPerDayUsd ?? Infinity);
  }
  if (a.maxCountPerHour !== undefined || b.maxCountPerHour !== undefined) {
    out.maxCountPerHour = Math.min(a.maxCountPerHour ?? Infinity, b.maxCountPerHour ?? Infinity);
  }
  return out;
}

type NormalizedRules = {
  maxPerTxUsd?: number;
  maxPerDayUsd?: number;
  maxCountPerHour?: number;
  minDeliveryRate?: number;
  requireAllow: boolean;
  /** Null when the caller did not write an expiry. */
  expiresAtMs: number | null;
  denyPayTo: string[];
  /** Null when the field was not written. An empty array is stored as []. */
  allowHosts: string[] | null;
  perPayee: Record<string, PayeeCaps>;
  perHost: Record<string, PayeeCaps>;
  perResourceId: Record<string, PayeeCaps>;
};

function refuse(refusedBy: SpendRuleRefusal): SpendRuleDecision {
  return { allow: false, refusedBy };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A written number that can be a cap: finite and not negative. Absent means "not written". */
function optionalCap(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return { ok: false };
  return { ok: true, value };
}

function optionalRate(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return { ok: false };
  return { ok: true, value };
}

/**
 * Turn the caller's object into the rules we know how to apply.
 * Null means the object is not a usable rule set (`invalid_rules`): a negative
 * cap, a cap written as a string, a rate outside 0–1, an expiry that is not a
 * date, or a list / per-payee map in the wrong shape. Unknown fields are ignored.
 */
function normalizeRules(rules: unknown): NormalizedRules | null {
  if (!isPlainObject(rules)) return null;
  const maxPerTxUsd = optionalCap(rules.maxPerTxUsd);
  const maxPerDayUsd = optionalCap(rules.maxPerDayUsd);
  const maxCountPerHour = optionalCap(rules.maxCountPerHour);
  const minDeliveryRate = optionalRate(rules.minDeliveryRate);
  if (!maxPerTxUsd.ok || !maxPerDayUsd.ok || !maxCountPerHour.ok || !minDeliveryRate.ok) return null;

  if (rules.requireAllow !== undefined && typeof rules.requireAllow !== "boolean") return null;

  let expiresAtMs: number | null = null;
  if (rules.expiresAt !== undefined) {
    if (typeof rules.expiresAt !== "string") return null;
    const parsed = Date.parse(rules.expiresAt);
    if (Number.isNaN(parsed)) return null;
    expiresAtMs = parsed;
  }

  if (rules.denyPayTo !== undefined) {
    if (!Array.isArray(rules.denyPayTo) || rules.denyPayTo.some((item) => typeof item !== "string")) return null;
  }

  const allowHosts = parseAllowHostsList(rules.allowHosts);
  if (rules.allowHosts !== undefined && allowHosts === null) return null;

  const parseCapsMap = (raw: unknown): Record<string, PayeeCaps> | null => {
    if (!isPlainObject(raw)) return null;
    const out: Record<string, PayeeCaps> = {};
    for (const [key, row] of Object.entries(raw)) {
      if (typeof key !== "string" || !isPlainObject(row)) return null;
      const day = optionalCap(row.maxPerDayUsd);
      const hour = optionalCap(row.maxCountPerHour);
      if (!day.ok || !hour.ok) return null;
      out[key] = {
        ...(day.value !== undefined ? { maxPerDayUsd: day.value } : {}),
        ...(hour.value !== undefined ? { maxCountPerHour: hour.value } : {}),
      };
    }
    return out;
  };

  let perPayee: Record<string, PayeeCaps> = {};
  if (rules.perPayee !== undefined) {
    const parsed = parseCapsMap(rules.perPayee);
    if (parsed === null) return null;
    perPayee = parsed;
  }
  const perHost: Record<string, PayeeCaps> = {};
  if (rules.perHost !== undefined) {
    const parsed = parseCapsMap(rules.perHost);
    if (parsed === null) return null;
    for (const [key, caps] of Object.entries(parsed)) {
      const normalized = hostKey(key);
      if (normalized === "") return null;
      const prev = perHost[normalized];
      perHost[normalized] = prev === undefined ? caps : mergePayeeCaps(prev, caps);
    }
  }
  let perResourceId: Record<string, PayeeCaps> = {};
  if (rules.perResourceId !== undefined) {
    const parsed = parseCapsMap(rules.perResourceId);
    if (parsed === null) return null;
    perResourceId = parsed;
  }

  return {
    ...(maxPerTxUsd.value !== undefined ? { maxPerTxUsd: maxPerTxUsd.value } : {}),
    ...(maxPerDayUsd.value !== undefined ? { maxPerDayUsd: maxPerDayUsd.value } : {}),
    ...(maxCountPerHour.value !== undefined ? { maxCountPerHour: maxCountPerHour.value } : {}),
    ...(minDeliveryRate.value !== undefined ? { minDeliveryRate: minDeliveryRate.value } : {}),
    requireAllow: rules.requireAllow === true,
    expiresAtMs,
    denyPayTo: Array.isArray(rules.denyPayTo) ? rules.denyPayTo.filter((item): item is string => typeof item === "string") : [],
    allowHosts,
    perPayee,
    perHost,
    perResourceId,
  };
}

/** Micro-dollars, with the same ulp tolerance SpendGuard uses so exact decimals stay exact. */
function toMicros(usd: number, direction: "up" | "down"): number {
  const x = usd * MICROS_PER_USD;
  const rounded = Math.round(x);
  if (Math.abs(x - rounded) <= Math.abs(x) * 4 * Number.EPSILON) return rounded;
  return direction === "up" ? Math.ceil(x) : Math.floor(x);
}

/** True when `amountUsd` is past `limitUsd`. An amount that is not a real non-negative number is past every cap. */
function exceeds(amountUsd: number, limitUsd: number): boolean {
  if (!Number.isFinite(amountUsd) || amountUsd < 0) return true;
  return toMicros(amountUsd, "up") > toMicros(limitUsd, "down");
}

function samePayee(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    if (Number(part) > 255) return false;
  }
  return true;
}

/** ASCII hostname or IPv4 literal for allowHosts and per-host caps (no IPv6, no URL). */
function isAsciiHostname(host: string): boolean {
  if (host === "" || host.includes(":")) return false;
  if (isIpv4Literal(host)) return true;
  const labels = host.split(".");
  if (labels.length === 0 || labels.some((label) => label === "")) return false;
  return labels.every((label) => HOST_LABEL.test(label));
}

/** Hostname for per-host caps: drops a trailing `:port` when the suffix is numeric. */
export function hostKey(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "") return "";
  const lower = trimmed.toLowerCase();
  const colon = lower.lastIndexOf(":");
  let core = colon > 0 && /^\d+$/.test(lower.slice(colon + 1)) ? lower.slice(0, colon) : lower;
  while (core.endsWith(".")) core = core.slice(0, -1);
  return core;
}

/** One allowHosts entry in the owner's rules file or setup flags. */
export function isAllowHostEntryValid(entry: string): boolean {
  if (typeof entry !== "string") return false;
  if (entry !== entry.trim()) return false;
  const raw = entry;
  if (raw === "") return false;
  if (/\s/.test(raw)) return false;
  if (raw.includes("/")) return false;
  if (/^https?:\/\//i.test(raw)) return false;
  if (/[^\x00-\x7F]/.test(raw)) return false;
  if (raw.includes("*") && !raw.startsWith("*.")) return false;
  const keyed = hostKey(raw);
  if (keyed === "") return false;
  if (keyed.startsWith("*.")) {
    const after = keyed.slice(2);
    if (after === "" || !after.includes(".")) return false;
    if (after.includes("*")) return false;
    return isAsciiHostname(after);
  }
  if (keyed.includes("*")) return false;
  return isAsciiHostname(keyed);
}

function parseAllowHostsList(raw: unknown): string[] | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (!isAllowHostEntryValid(item)) return null;
    out.push(hostKey(item.trim()));
  }
  return out;
}

function hostMatchesAllowEntry(host: string, entry: string): boolean {
  if (entry.startsWith("*.")) {
    const suffix = entry.slice(1);
    const base = entry.slice(2);
    if (host === base) return false;
    if (!host.endsWith(suffix)) return false;
    const prefix = host.slice(0, host.length - suffix.length);
    return prefix.length > 0 && !prefix.endsWith(".");
  }
  return host === hostKey(entry);
}

function hostAllowedByList(host: string, allowHosts: string[]): boolean {
  const key = hostKey(host);
  if (key === "" || !isAsciiHostname(key)) return false;
  return allowHosts.some((entry) => hostMatchesAllowEntry(key, entry));
}

function inWindow(row: SpendRecord, nowMs: number, windowMs: number): boolean {
  return typeof row.at === "number" && Number.isFinite(row.at) && row.at >= nowMs - windowMs;
}

function rowsFor(
  history: SpendRecord[],
  nowMs: number,
  windowMs: number,
  match?: { payTo?: string; host?: string; resourceId?: string },
): SpendRecord[] {
  return history.filter((row) => {
    if (!inWindow(row, nowMs, windowMs)) return false;
    if (match?.payTo !== undefined) {
      return typeof row.payTo === "string" && samePayee(row.payTo, match.payTo);
    }
    if (match?.host !== undefined) {
      return typeof row.host === "string" && hostKey(row.host) === hostKey(match.host);
    }
    if (match?.resourceId !== undefined) {
      return typeof row.resourceId === "string" && row.resourceId === match.resourceId;
    }
    return true;
  });
}

/** The running total plus this payment, in micro-dollars. A row with an unusable amount fails closed. */
function totalWouldExceed(rows: SpendRecord[], amountUsd: number, limitUsd: number): boolean {
  if (!Number.isFinite(amountUsd) || amountUsd < 0) return true;
  let total = toMicros(amountUsd, "up");
  for (const row of rows) {
    if (typeof row.amountUsd !== "number" || !Number.isFinite(row.amountUsd) || row.amountUsd < 0) return true;
    total += toMicros(row.amountUsd, "up");
  }
  return total > toMicros(limitUsd, "down");
}

/** Host caps after normalization (hostKey merge and the tighter of duplicate keys). */
export function hostCapForSpendRules(rules: SpendRules, host: string): PayeeCaps | undefined {
  const normalized = normalizeRules(rules);
  if (normalized === null) return undefined;
  const key = hostKey(host);
  if (key === "") return undefined;
  return capsForKey(normalized.perHost, key, true);
}

function capsForKey(map: Record<string, PayeeCaps>, key: string, caseInsensitive: boolean): PayeeCaps | undefined {
  const needle = caseInsensitive ? key.toLowerCase() : key;
  for (const [entry, caps] of Object.entries(map)) {
    const hay = caseInsensitive ? entry.toLowerCase() : entry;
    if (hay === needle) return caps;
  }
  return undefined;
}

/**
 * May this payment proceed? `history` is what has already been paid (this
 * payment is not in it). `nowMs` is the clock the windows are measured from.
 */
export function evaluateSpendRules(
  rules: SpendRules,
  intent: SpendIntent,
  history: SpendRecord[],
  nowMs: number,
): SpendRuleDecision {
  const normalized = normalizeRules(rules);
  if (!normalized || !Array.isArray(history) || typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    return refuse("invalid_rules");
  }

  if (normalized.expiresAtMs !== null && nowMs >= normalized.expiresAtMs) return refuse("rules_expired");

  if (normalized.allowHosts !== null) {
    const hostForAllow = typeof intent?.host === "string" ? intent.host : "";
    if (!hostAllowedByList(hostForAllow, normalized.allowHosts)) return refuse("host_not_allowed");
  }

  const payTo = typeof intent?.payTo === "string" ? intent.payTo : "";
  if (payTo !== "" && normalized.denyPayTo.some((denied) => samePayee(denied, payTo))) return refuse("deny_pay_to");

  if (normalized.maxPerTxUsd !== undefined && exceeds(intent?.amountUsd, normalized.maxPerTxUsd)) {
    return refuse("max_per_tx");
  }

  if (normalized.requireAllow && intent?.recommendation !== "ALLOW") return refuse("require_allow");

  if (normalized.minDeliveryRate !== undefined) {
    const rate = intent?.deliveryRate;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < normalized.minDeliveryRate) {
      return refuse("min_delivery_rate");
    }
  }

  const payeeCap = payTo !== "" ? capsForKey(normalized.perPayee, payTo, true) : undefined;
  if (payeeCap?.maxPerDayUsd !== undefined) {
    const rows = rowsFor(history, nowMs, DAY_MS, { payTo });
    if (totalWouldExceed(rows, intent?.amountUsd, payeeCap.maxPerDayUsd)) return refuse("payee_max_per_day");
  }
  if (payeeCap?.maxCountPerHour !== undefined) {
    const rows = rowsFor(history, nowMs, HOUR_MS, { payTo });
    if (rows.length + 1 > payeeCap.maxCountPerHour) return refuse("payee_max_count_per_hour");
  }

  const host = typeof intent?.host === "string" ? hostKey(intent.host) : "";
  const hostCap = host !== "" ? capsForKey(normalized.perHost, host, true) : undefined;
  if (hostCap?.maxPerDayUsd !== undefined) {
    const rows = rowsFor(history, nowMs, DAY_MS, { host });
    if (totalWouldExceed(rows, intent?.amountUsd, hostCap.maxPerDayUsd)) return refuse("host_max_per_day");
  }
  if (hostCap?.maxCountPerHour !== undefined) {
    const rows = rowsFor(history, nowMs, HOUR_MS, { host });
    if (rows.length + 1 > hostCap.maxCountPerHour) return refuse("host_max_count_per_hour");
  }

  const resourceId = typeof intent?.resourceId === "string" ? intent.resourceId : "";
  const resourceCap = resourceId !== "" ? capsForKey(normalized.perResourceId, resourceId, false) : undefined;
  if (resourceCap?.maxPerDayUsd !== undefined) {
    const rows = rowsFor(history, nowMs, DAY_MS, { resourceId });
    if (totalWouldExceed(rows, intent?.amountUsd, resourceCap.maxPerDayUsd)) return refuse("resource_max_per_day");
  }
  if (resourceCap?.maxCountPerHour !== undefined) {
    const rows = rowsFor(history, nowMs, HOUR_MS, { resourceId });
    if (rows.length + 1 > resourceCap.maxCountPerHour) return refuse("resource_max_count_per_hour");
  }

  if (normalized.maxPerDayUsd !== undefined) {
    const rows = rowsFor(history, nowMs, DAY_MS);
    if (totalWouldExceed(rows, intent?.amountUsd, normalized.maxPerDayUsd)) return refuse("max_per_day");
  }
  if (normalized.maxCountPerHour !== undefined) {
    const rows = rowsFor(history, nowMs, HOUR_MS);
    if (rows.length + 1 > normalized.maxCountPerHour) return refuse("max_count_per_hour");
  }

  return { allow: true, refusedBy: null };
}
