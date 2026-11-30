import { MIN_SAMPLE } from "./accuracy";
import { countHardFlags, hasUnavailableInput } from "./verdict";
import { DELIVERED_SET_RULE, type DeliveredSetRule } from "@/lib/benchmark/delivered-set";

// ============================================================
// Vouch — operator-benchmark report arithmetic (2026-08-06).
//
// Pure on purpose, same as accuracy.ts: these numbers land on the public
// /accuracy page under the "Operator benchmark" heading, so the arithmetic
// is unit-tested without a database.
//
// This is a DIFFERENT question from the external accuracy report. External:
// "of the verdicts customers requested, what happened afterwards?" —
// outcomes arrive later. Benchmark: "against addresses whose outcome is
// already publicly known, does the engine say the right thing?" — the truth
// predates the verdict. Mixing the two would let self-seeded rows pad the
// external sample, which is exactly the fabrication this product exists to
// reject; the split is enforced at the SQL layer (outcome-reader.ts
// partitions on source = 'operator_benchmark').
//
// Scoring rules (documented on /accuracy):
//   known-bad  + BLOCK/WARN → detected (true positive)
//   known-bad  + ALLOW      → missed  (false negative — the bad number)
//   known-good + ALLOW      → allowed (true negative)
//   known-good + WARN       → warned  (friction; reported, not a rate)
//   known-good + BLOCK      → blocked (false positive — the bad number)
// Each address counts ONCE per report using its most recent scan — weekly
// re-scans refresh the measurement, they must not multiply the sample.
// ============================================================

/** Row shape the benchmark reader produces (outcome-reader.ts). */
export interface BenchmarkRow {
  /** lowercase benchmark address (verdict_outcomes.related_wallet) */
  relatedWallet: string | null;
  /** recommendation of the seeded verdict at scan time */
  recommendation: string | null;
  /** confirmed_fraud (known-bad) | confirmed_legitimate (known-good) */
  outcomeType: string;
  detectedAt: string | Date | null;
  /**
   * The seeded verdict's stored signals (trust_events.signals). Optional so a
   * reader that does not select it still compiles; absent means the cause of a
   * WARN/BLOCK is reported as "signals_missing", never guessed.
   */
  signals?: unknown;
}

/**
 * Why a benchmark verdict was not ALLOW (2026-11-30, TEN_OUT_OF_TEN A-X R1).
 *
 * Read from the signals the engine itself stored on the seeded verdict, in a
 * fixed order (first match wins), so every not-ALLOW row lands in exactly one
 * cause and the counts add up to warned + blocked:
 *   unmeasured_input     a read failed (*_unavailable): fail-closed, not a finding
 *   sybil_flag           a hard sybil flag was raised about the subject
 *   no_payment_history   0 verified x402 settlements and 0 L1 purchases. The
 *                        0.40 economic axis then sits at its 30 floor, and a
 *                        bare wallet tops out at 50 (WARN) whatever its age
 *                        and tx count (tests/benchmark.test.ts pins the arithmetic,
 *                        docs/ops/benchmark-2026-12.md explains it).
 *   below_allow_threshold payment history exists, the score is still under 70
 *   signals_missing      the row carries no signals to read
 */
export type BenchmarkVerdictCause =
  | "unmeasured_input"
  | "sybil_flag"
  | "no_payment_history"
  | "below_allow_threshold"
  | "signals_missing";

export const BENCHMARK_VERDICT_CAUSES: readonly BenchmarkVerdictCause[] = [
  "unmeasured_input",
  "sybil_flag",
  "no_payment_history",
  "below_allow_threshold",
  "signals_missing",
];

type StoredSignals = {
  benchmark?: { set?: unknown; cause?: unknown };
  x402?: { paymentCount?: unknown; l1PurchaseCount?: unknown };
  sybil?: { flags?: unknown };
};

function asCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function classifyVerdictCause(signals: unknown): BenchmarkVerdictCause {
  if (!signals || typeof signals !== "object") return "signals_missing";
  const s = signals as StoredSignals;
  // The second known-good set (payee engine, delivered-runner.ts) stores its cause at write
  // time, because payee signals have a different shape.
  const stored = s.benchmark?.cause;
  if (typeof stored === "string" && (BENCHMARK_VERDICT_CAUSES as readonly string[]).includes(stored)) {
    return stored as BenchmarkVerdictCause;
  }
  if (s.benchmark?.set !== undefined) return "signals_missing";
  const rawFlags = s.sybil?.flags;
  const flags = Array.isArray(rawFlags) ? rawFlags.filter((f): f is string => typeof f === "string") : [];
  if (hasUnavailableInput(flags)) return "unmeasured_input";
  if (countHardFlags(flags) > 0) return "sybil_flag";
  if (!s.x402) return "signals_missing";
  if (asCount(s.x402.paymentCount) === 0 && asCount(s.x402.l1PurchaseCount) === 0) {
    return "no_payment_history";
  }
  return "below_allow_threshold";
}

function emptyCauses(): Record<BenchmarkVerdictCause, number> {
  return Object.fromEntries(BENCHMARK_VERDICT_CAUSES.map((c) => [c, 0])) as Record<
    BenchmarkVerdictCause,
    number
  >;
}

export interface BenchmarkReport {
  /** distinct labeled addresses with at least one scan in the window */
  knownBad: {
    total: number;
    detected: number; // BLOCK or WARN
    blocked: number;
    warned: number;
    missed: number; // ALLOW — false negatives
    /** detected / total, null below minSample */
    detectionRate: number | null;
    /** missed / total, null below minSample — the unflattering number */
    missRate: number | null;
  };
  knownGood: {
    total: number;
    allowed: number;
    warned: number;
    blocked: number; // false positives
    /** blocked / total, null below minSample — the unflattering number */
    falsePositiveRate: number | null;
    /** Why each not-ALLOW address (warned + blocked) was not ALLOW. Sums to warned + blocked. */
    notAllowedCauses: Record<BenchmarkVerdictCause, number>;
    /** Age in whole days of the scans these counts rest on (latest scan per address). */
    scanAgeDays: { newest: number; oldest: number } | null;
  };
  /** raw scan rows in the window (each address may have several) */
  scans: number;
  lastScanAt: string | null;
  /** Addresses scanned on the UTC day of lastScanAt. A "most recent" scan can be one address. */
  lastScanAddresses: number;
  /** Latest UTC day whose scans covered at least half of the addresses in the window. */
  lastBroadScan: { date: string; addresses: number } | null;
  minSample: number;
  methodologyVersion: 1;
}

function toTime(value: string | Date | null): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

export function computeBenchmarkReport(rows: BenchmarkRow[], nowMs: number = Date.now()): BenchmarkReport {
  // Latest scan per address. Rows with no wallet or an unknown outcome type
  // are ignored defensively — an unclassifiable row must not move a
  // published rate (same rule as accuracy.ts).
  const latest = new Map<string, BenchmarkRow>();
  let scans = 0;
  let lastScanMs = 0;
  const addressesByDay = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.relatedWallet) continue;
    if (row.outcomeType !== "confirmed_fraud" && row.outcomeType !== "confirmed_legitimate") {
      continue;
    }
    scans += 1;
    const t = toTime(row.detectedAt);
    if (t > lastScanMs) lastScanMs = t;
    const key = row.relatedWallet.toLowerCase();
    if (t > 0) {
      const day = new Date(t).toISOString().slice(0, 10);
      const seen = addressesByDay.get(day) ?? new Set<string>();
      seen.add(key);
      addressesByDay.set(day, seen);
    }
    const existing = latest.get(key);
    if (!existing || t >= toTime(existing.detectedAt)) {
      latest.set(key, row);
    }
  }

  const bad = { total: 0, detected: 0, blocked: 0, warned: 0, missed: 0 };
  const good = { total: 0, allowed: 0, warned: 0, blocked: 0 };
  const goodCauses = emptyCauses();
  let goodNewestMs = 0;
  let goodOldestMs = Number.POSITIVE_INFINITY;

  for (const row of latest.values()) {
    const rec = row.recommendation?.toUpperCase();
    if (rec !== "ALLOW" && rec !== "WARN" && rec !== "BLOCK") continue;
    if (row.outcomeType === "confirmed_fraud") {
      bad.total += 1;
      if (rec === "BLOCK") {
        bad.blocked += 1;
        bad.detected += 1;
      } else if (rec === "WARN") {
        bad.warned += 1;
        bad.detected += 1;
      } else {
        bad.missed += 1;
      }
    } else {
      good.total += 1;
      const t = toTime(row.detectedAt);
      if (t > 0) {
        if (t > goodNewestMs) goodNewestMs = t;
        if (t < goodOldestMs) goodOldestMs = t;
      }
      if (rec === "ALLOW") good.allowed += 1;
      else {
        if (rec === "WARN") good.warned += 1;
        else good.blocked += 1;
        goodCauses[classifyVerdictCause(row.signals)] += 1;
      }
    }
  }

  const lastScanAddresses = lastScanMs > 0 ? (addressesByDay.get(new Date(lastScanMs).toISOString().slice(0, 10))?.size ?? 0) : 0;
  const broadDays = [...addressesByDay.entries()]
    .filter(([, seen]) => seen.size * 2 >= latest.size)
    .map(([date, seen]) => ({ date, addresses: seen.size }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const rate = (num: number, den: number): number | null =>
    den >= MIN_SAMPLE ? Math.round((num / den) * 1000) / 10 : null;

  return {
    knownBad: {
      ...bad,
      detectionRate: rate(bad.detected, bad.total),
      missRate: rate(bad.missed, bad.total),
    },
    knownGood: {
      ...good,
      falsePositiveRate: rate(good.blocked, good.total),
      notAllowedCauses: goodCauses,
      scanAgeDays:
        goodNewestMs > 0
          ? {
              newest: Math.max(0, Math.floor((nowMs - goodNewestMs) / 86_400_000)),
              oldest: Math.max(0, Math.floor((nowMs - goodOldestMs) / 86_400_000)),
            }
          : null,
    },
    scans,
    lastScanAt: lastScanMs > 0 ? new Date(lastScanMs).toISOString() : null,
    lastScanAddresses,
    lastBroadScan: broadDays[0] ?? null,
    minSample: MIN_SAMPLE,
    methodologyVersion: 1,
  };
}

/**
 * The second known-good set (sellers with L1 delivery records, 2026-11-30), reported beside the
 * first and never added to it. Same per-address arithmetic as computeBenchmarkReport (latest scan
 * per address, causes, scan age), with the selection rule attached so a reader can see what was
 * measured. The set has no known-bad side.
 */
export interface DeliveredBenchmarkReport {
  rule: DeliveredSetRule;
  knownGood: BenchmarkReport["knownGood"] & { allowRate: number | null };
  scans: number;
  lastScanAt: string | null;
  minSample: number;
  /** Why this number is not an independent check. Always present. */
  caveat: string;
}

export const DELIVERED_SET_CAVEAT =
  "The set is chosen by L1 delivery records, and the payee engine uses those records as evidence. A high ALLOW share shows agreement with what vet402 observed, not an independent check.";

export function computeDeliveredBenchmarkReport(rows: BenchmarkRow[], nowMs: number = Date.now()): DeliveredBenchmarkReport {
  const base = computeBenchmarkReport(
    rows.filter((r) => r.outcomeType === "confirmed_legitimate"),
    nowMs,
  );
  const allowRate = base.knownGood.total >= MIN_SAMPLE ? Math.round((base.knownGood.allowed / base.knownGood.total) * 1000) / 10 : null;
  return {
    rule: DELIVERED_SET_RULE,
    knownGood: { ...base.knownGood, allowRate },
    scans: base.scans,
    lastScanAt: base.lastScanAt,
    minSample: base.minSample,
    caveat: DELIVERED_SET_CAVEAT,
  };
}
