// ============================================================
// vet402 — operator benchmark runner for the second known-good set
// (sellers with L1 delivery records, delivered-set.ts) (2026-11-30).
//
// Separate from runner.ts on purpose: the first set's scan, its budget and its
// rows do not change. This one runs from its own weekly cron.
//
// Rows keep source = OPERATOR_BENCHMARK_SOURCE and signals.kind =
// BENCHMARK_SEED_KIND, so every existing exclusion still holds: the external
// accuracy report (outcome-reader.ts) and the payee engine's outcome feed
// (outcome-writer.ts) both drop operator_benchmark rows. The set is told apart by
// evidence.benchmarkSet = DELIVERED_SET_NAME, and fetchBenchmarkRows leaves those
// rows out, so the first set's figures stay exactly as they were.
//
// Scored with the payee engine (scorePayeeWallet), the "should my agent pay this
// wallet" question, which is the one a seller is asked.
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { trustEvents, verdictOutcomes } from "@/lib/db/schema";
import { scorePayeeWallet } from "@/lib/scoring/payee-engine";
import { withDeadline } from "@/lib/util/deadline";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { BENCHMARK_SEED_KIND, OPERATOR_BENCHMARK_SOURCE } from "./dataset";
import {
  DELIVERED_SET_NAME,
  DELIVERED_SET_RULE_VERSION,
  deliveredSetCandidatesSql,
  deliveredSetEntryId,
  selectDeliveredSet,
  type DeliveredSetCandidate,
} from "./delivered-set";
import { errorReasonKey, orderByStaleness, tallyErrorReason, toLastScannedMap } from "./runner";

const DEFAULT_TIME_BUDGET_MS = 240_000;
const PER_ENTRY_MAX_MS = 20_000;

export type DeliveredBenchmarkScanResult = {
  selected: number;
  scanned: number;
  recorded: number;
  unmeasured: number;
  errors: number;
  skipped: number;
  ruleVersion: number;
  errorReasons?: Record<string, number>;
};

/** Cause stored on the row, read back by classifyVerdictCause (benchmark-report.ts). */
export function payeeVerdictCause(result: {
  recommendation: string;
  degraded: boolean;
  signalsUnavailable: readonly string[];
}): "unmeasured_input" | "below_allow_threshold" | null {
  if (result.recommendation === "ALLOW") return null;
  if (result.degraded || result.signalsUnavailable.length > 0) return "unmeasured_input";
  return "below_allow_threshold";
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  const rows =
    (result as { rows?: Array<Record<string, unknown>> })?.rows ?? (result as Array<Record<string, unknown>>);
  return Array.isArray(rows) ? rows : [];
}

async function readCandidates(): Promise<DeliveredSetCandidate[]> {
  const db = getDb();
  if (!db) return [];
  const res = await db.execute(deliveredSetCandidatesSql());
  return rowsOf(res).flatMap((r) =>
    typeof r.pay_to === "string"
      ? [{ payTo: r.pay_to, delivered: Number(r.delivered ?? 0), judgedSettled: Number(r.judged_settled ?? 0) }]
      : [],
  );
}

async function readLastScannedAt(): Promise<Map<string, number>> {
  const db = getDb();
  if (!db) return new Map();
  try {
    const res = await db.execute(sql`
      SELECT lower(related_wallet) AS wallet, MAX(detected_at) AS last_at
      FROM verdict_outcomes
      WHERE source = ${OPERATOR_BENCHMARK_SOURCE}
        AND evidence->>'benchmarkSet' = ${DELIVERED_SET_NAME}
        AND related_wallet IS NOT NULL
      GROUP BY lower(related_wallet)
    `);
    return toLastScannedMap(res);
  } catch (error) {
    logServerErrorSafe("benchmark_delivered_last_scanned", error);
    return new Map();
  }
}

export async function runDeliveredBenchmarkScan(options?: { timeBudgetMs?: number }): Promise<DeliveredBenchmarkScanResult> {
  const db = getDb();
  const started = Date.now();
  const budget = options?.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
  const errorReasons: Record<string, number> = {};
  const result: DeliveredBenchmarkScanResult = {
    selected: 0,
    scanned: 0,
    recorded: 0,
    unmeasured: 0,
    errors: 0,
    skipped: 0,
    ruleVersion: DELIVERED_SET_RULE_VERSION,
  };
  if (!db) return result;

  const set = selectDeliveredSet(await readCandidates());
  result.selected = set.length;
  const last = await readLastScannedAt();
  // orderByStaleness takes the dataset entry shape. Everything here is "good".
  const ordered = orderByStaleness(
    set.map((c) => ({ address: c.payTo, label: "good" as const, category: "l1_delivered", sourceName: "", sourceUrl: "", note: "" })),
    last,
  );
  const byAddress = new Map(set.map((c) => [c.payTo, c]));

  for (const entry of ordered) {
    const remaining = budget - (Date.now() - started);
    if (remaining <= 0) {
      result.skipped += 1;
      continue;
    }
    const candidate = byAddress.get(entry.address)!;
    result.scanned += 1;
    try {
      const score = await withDeadline(
        scorePayeeWallet(candidate.payTo),
        Math.min(PER_ENTRY_MAX_MS, remaining),
        "benchmark_delivered_score",
      );
      // Same definition as the first set: a verdict that could not read its inputs is our own
      // measurement gap, not a finding about the seller. Count it, do not record it.
      if (score.degraded) {
        result.unmeasured += 1;
        continue;
      }
      await recordOne(candidate, score);
      result.recorded += 1;
    } catch (error) {
      result.errors += 1;
      tallyErrorReason(errorReasons, errorReasonKey(error));
    }
  }
  if (Object.keys(errorReasons).length > 0) result.errorReasons = errorReasons;
  return result;
}

async function recordOne(
  candidate: DeliveredSetCandidate,
  score: Awaited<ReturnType<typeof scorePayeeWallet>>,
): Promise<void> {
  const db = getDb();
  if (!db) throw new Error("no_db");
  const entryId = deliveredSetEntryId(candidate.payTo);
  const cause = payeeVerdictCause(score);
  const inserted = await db
    .insert(trustEvents)
    .values({
      apiKeyId: null,
      agentId: null,
      wallet: candidate.payTo,
      trustScore: score.score,
      recommendation: score.recommendation,
      signals: {
        kind: BENCHMARK_SEED_KIND,
        benchmark: {
          set: DELIVERED_SET_NAME,
          ruleVersion: DELIVERED_SET_RULE_VERSION,
          entryId,
          label: "good",
          cause,
        },
        payee: score.signals,
        signalsUnavailable: score.signalsUnavailable,
      },
      manualOverride: "false",
      blockReason: null,
      disclaimer: score.disclaimer,
      cacheExpiresAt: new Date(score.cacheExpiresAt),
    })
    .returning();
  const trustEventId = inserted[0]?.id;
  if (!trustEventId) throw new Error("benchmark_delivered_no_trust_event");
  await db
    .insert(verdictOutcomes)
    .values({
      trustEventId,
      outcomeType: "confirmed_legitimate",
      relatedWallet: candidate.payTo,
      windowMinutes: 0,
      source: OPERATOR_BENCHMARK_SOURCE,
      evidence: {
        benchmark: true,
        benchmarkSet: DELIVERED_SET_NAME,
        ruleVersion: DELIVERED_SET_RULE_VERSION,
        entryId,
        delivered: candidate.delivered,
        judgedSettled: candidate.judgedSettled,
      },
    })
    .onConflictDoNothing();
}
