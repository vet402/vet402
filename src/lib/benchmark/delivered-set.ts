// ============================================================
// vet402 — operator benchmark, second known-good set: sellers with L1 delivery
// records (2026-11-30・TEN_OUT_OF_TEN A-X 執行の判断 (a)).
//
// WHY. The first known-good set (dataset.ts) is long-running, publicly attributed
// wallets whose reputation was earned off Base. The engine answers a different
// question: is there verified payment evidence on Base. This second set asks the
// engine about sellers vet402 itself has paid and seen deliver. It is reported
// BESIDE the first set, never merged into it, and the first set is not changed.
//
// THE RULE (fixed here and in docs/ops/benchmark-delivered-set.md, version
// DELIVERED_SET_RULE_VERSION). From x402_l1_purchases in the last
// DELIVERED_SET_WINDOW_DAYS days, grouped by lower(pay_to):
//   - delivered >= DELIVERED_SET_MIN_DELIVERED          (deliveredPredicate)
//   - delivered / judged settled >= DELIVERED_SET_MIN_DELIVERED_PCT
//       judged settled = status 'settled' minus the held settled_4xx rows minus the
//       settled rows whose result vet402 did not see (202 Accepted / no HTTP answer,
//       settledResultUnseenPredicate, since version 2 on 2026-12-08)
//       (the same denominator as deliveryRatePct, delivery.ts)
//   - pay_to is an EVM address (the payee engine scores EVM wallets)
//   - pay_to is not on the operator's own denylist (operatorExclusionPredicate)
//   - at most DELIVERED_SET_MAX_ENTRIES, ordered by delivered desc, then pay_to asc
// Changing any of these bumps DELIVERED_SET_RULE_VERSION and the doc.
//
// IDS, NOT NAMES. Each entry is carried as `l1d-` + the first 12 hex of
// sha256(lower(pay_to)). Public surfaces show aggregates only. The address stays
// in verdict_outcomes.related_wallet, as for the first set, so a re-scan can find
// the latest row per seller.
//
// READ THIS BEFORE QUOTING THE NUMBER. The payee engine uses L1 delivery records
// as evidence, and the set is chosen by those same records. A high ALLOW share
// here shows the engine is consistent with what vet402 observed. It is not an
// independent check of the engine.
// ============================================================
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate, inconclusiveSettledPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";

export const DELIVERED_SET_NAME = "l1_delivered" as const;
export const DELIVERED_SET_RULE_VERSION = 2;
export const DELIVERED_SET_WINDOW_DAYS = 30;
export const DELIVERED_SET_MIN_DELIVERED = 5;
export const DELIVERED_SET_MIN_DELIVERED_PCT = 90;
export const DELIVERED_SET_MAX_ENTRIES = 25;

export type DeliveredSetRule = {
  name: typeof DELIVERED_SET_NAME;
  version: number;
  windowDays: number;
  minDelivered: number;
  minDeliveredPctOfJudgedSettled: number;
  maxEntries: number;
  engine: "payee";
};

/** The rule as published on /api/v1/accuracy. */
export const DELIVERED_SET_RULE: DeliveredSetRule = {
  name: DELIVERED_SET_NAME,
  version: DELIVERED_SET_RULE_VERSION,
  windowDays: DELIVERED_SET_WINDOW_DAYS,
  minDelivered: DELIVERED_SET_MIN_DELIVERED,
  minDeliveredPctOfJudgedSettled: DELIVERED_SET_MIN_DELIVERED_PCT,
  maxEntries: DELIVERED_SET_MAX_ENTRIES,
  engine: "payee",
};

export function deliveredSetEntryId(payTo: string): string {
  return `l1d-${createHash("sha256").update(payTo.toLowerCase()).digest("hex").slice(0, 12)}`;
}

export type DeliveredSetCandidate = { payTo: string; delivered: number; judgedSettled: number };

/**
 * The same rule in TypeScript, applied to already-grouped counts. The SQL below
 * pre-filters with the identical thresholds. This function is the one the tests
 * pin, and the runner runs the SQL result through it once more, so the rule has
 * one definition that both paths must agree with.
 */
export function selectDeliveredSet(candidates: readonly DeliveredSetCandidate[]): DeliveredSetCandidate[] {
  return candidates
    .filter((c) => /^0x[0-9a-fA-F]{40}$/.test(c.payTo))
    .filter((c) => c.delivered >= DELIVERED_SET_MIN_DELIVERED)
    .filter((c) => c.judgedSettled > 0 && c.delivered * 100 >= DELIVERED_SET_MIN_DELIVERED_PCT * c.judgedSettled)
    .map((c) => ({ ...c, payTo: c.payTo.toLowerCase() }))
    .sort((a, b) => b.delivered - a.delivered || a.payTo.localeCompare(b.payTo))
    .slice(0, DELIVERED_SET_MAX_ENTRIES);
}

/**
 * Candidate SELECT over x402_l1_purchases (alias p). Returns pay_to, delivered, judged_settled.
 * judged_settled = settled − held settled_4xx − settled result unseen (202 Accepted / no HTTP answer, rules 2026-12-08.1).
 */
export function deliveredSetCandidatesSql(): SQL {
  const delivered = sql.raw(deliveredPredicate("p"));
  const heldSettled = sql.raw(inconclusiveSettledPredicate("p"));
  const unseen = sql.raw(settledResultUnseenPredicate("p"));
  const judged = sql`(count(*) FILTER (WHERE p.status = 'settled') - count(*) FILTER (WHERE ${heldSettled}) - count(*) FILTER (WHERE ${unseen}))`;
  return sql`
    SELECT lower(p.pay_to) AS pay_to,
           count(*) FILTER (WHERE ${delivered})::int AS delivered,
           ${judged}::int AS judged_settled
    FROM x402_l1_purchases p
    WHERE p.attempted_at > now() - make_interval(days => ${DELIVERED_SET_WINDOW_DAYS})
      AND p.pay_to ~* '^0x[0-9a-f]{40}$'
      AND ${operatorExclusionPredicate("p")}
      AND ${sql.raw(publicPurchaseVisible("p"))}
    GROUP BY lower(p.pay_to)
    HAVING count(*) FILTER (WHERE ${delivered}) >= ${DELIVERED_SET_MIN_DELIVERED}
       AND count(*) FILTER (WHERE ${delivered}) * 100 >= ${DELIVERED_SET_MIN_DELIVERED_PCT} * ${judged}
       AND ${judged} > 0
    ORDER BY delivered DESC, pay_to ASC
    LIMIT ${DELIVERED_SET_MAX_ENTRIES}
  `;
}
