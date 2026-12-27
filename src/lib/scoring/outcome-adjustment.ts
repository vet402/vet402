// ============================================================
// NEGATIVE_OUTCOME_TYPES、POSITIVE_OUTCOME_TYPES、OutcomeTrust、EMPTY_OUTCOME_TRUST、OutcomeAdjustment、applyOutcomeAdjustment を export する。
// 入口: NEGATIVE_OUTCOME_TYPES、POSITIVE_OUTCOME_TYPES、OutcomeTrust、EMPTY_OUTCOME_TRUST、OutcomeAdjustment、applyOutcomeAdjustment。
// ============================================================
import type { WalletOutcomeRow } from "@/lib/db/outcome-writer";

/**
 * How a wallet's recorded outcome history moves its PUBLIC payee score, the
 * number the SDK's SpendGuard reads before releasing funds.
 *
 * THE RULE. A negative label moves the public score only when the chain ties it
 * to the subject wallet:
 *
 *   TRUSTED  (caps the score), either of:
 *     - source = 'auto'          the system observed the chain itself
 *                                (rug_pull_outflow), not a partner's claim.
 *     - verified counterparty    the reporting key controls a wallet that
 *                                settled an x402 payment TO the subject (see
 *                                getNegativeReporterCorroboration). One such
 *                                report is enough.
 *
 *   UNCORROBORATED (kept, disclosed, no effect on the score): every other
 *     partner report. The number of reporters, keys or accounts does not change
 *     that. When a reporter later proves a payment to the wallet, the same row
 *     becomes trusted.
 *
 * This module is pure (no DB, no chain), so the decision is unit-testable in
 * isolation (tests/vet402-negative-poison.test.ts). The DB layer gathers who is
 * a verified counterparty and passes it in as `OutcomeTrust`.
 */

export const NEGATIVE_OUTCOME_TYPES = new Set([
  "rug_pull_outflow",
  "confirmed_fraud",
  "chargeback_dispute",
]);
export const POSITIVE_OUTCOME_TYPES = new Set([
  "sustained_healthy_activity",
  "confirmed_legitimate",
]);

export type OutcomeTrust = {
  /**
   * Reporter apiKeyIds shown to control a wallet that actually settled an x402
   * payment TO the subject wallet (score-eligible: on-chain USDC, amount- and
   * ownership-verified). A single report from one of these is trusted.
   */
  verifiedCounterparties: Set<string>;
};

export const EMPTY_OUTCOME_TRUST: OutcomeTrust = {
  verifiedCounterparties: new Set(),
};

export type OutcomeAdjustment = {
  score: number;
  adjustment: number;
  /** Every outcome type observed, trusted or not — for disclosure. */
  types: string[];
  /** Negative types that met the trust bar and DID cap the score. */
  trustedNegativeTypes: string[];
  /** Negative types retained but not corroborated — disclosed, no score effect. */
  uncorroboratedNegativeTypes: string[];
  /** Positive types present. */
  positiveTypes: string[];
};

function isPartnerSource(source: string): boolean {
  return source.startsWith("partner:");
}

/**
 * Fold a wallet's outcome history into its score. Pure and deterministic.
 *
 *   trusted negative present   → cap at 15 (the BLOCK the negative earns)
 *   else positive present      → +8
 *   else                       → unchanged
 *
 * An uncorroborated negative alone changes nothing — it is disclosed via the
 * returned list and the engine's flags, but the money-facing number does not
 * move on it.
 */
export function applyOutcomeAdjustment(
  score: number,
  outcomes: WalletOutcomeRow[],
  trust: OutcomeTrust = EMPTY_OUTCOME_TRUST,
): OutcomeAdjustment {
  const positiveTypes = new Set<string>();
  const trustedNegativeTypes = new Set<string>();
  const uncorroboratedNegativeTypes = new Set<string>();

  for (const row of outcomes) {
    if (POSITIVE_OUTCOME_TYPES.has(row.outcomeType)) {
      positiveTypes.add(row.outcomeType);
      continue;
    }
    if (!NEGATIVE_OUTCOME_TYPES.has(row.outcomeType)) continue;

    // Auto (chain-observed by us) and non-partner sources are trusted as before.
    if (!isPartnerSource(row.source)) {
      trustedNegativeTypes.add(row.outcomeType);
      continue;
    }
    // A partner report from a proven counterparty is trusted on its own.
    if (row.apiKeyId != null && trust.verifiedCounterparties.has(row.apiKeyId)) {
      trustedNegativeTypes.add(row.outcomeType);
      continue;
    }
    uncorroboratedNegativeTypes.add(row.outcomeType);
  }

  const allTypes = [...new Set(outcomes.map((row) => row.outcomeType))];

  let adjusted = score;
  if (trustedNegativeTypes.size > 0) {
    adjusted = Math.min(score, 15);
  } else if (positiveTypes.size > 0) {
    adjusted = Math.max(0, Math.min(100, Math.round(score + 8)));
  }

  return {
    score: adjusted,
    adjustment: adjusted - score,
    types: allTypes,
    trustedNegativeTypes: [...trustedNegativeTypes],
    uncorroboratedNegativeTypes: [...uncorroboratedNegativeTypes],
    positiveTypes: [...positiveTypes],
  };
}
