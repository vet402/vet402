// ============================================================
// Which reports may move a wallet's PUBLIC payee score (the number the SDK's
// SpendGuard reads before releasing funds).
//
// A negative label caps the score only when the chain ties it to the wallet:
// auto (chain-observed) or a verified counterparty (the reporter paid the
// subject). Every other partner report is kept and disclosed, and the score
// stays as measured, whatever the number of reporters.
//
// Run: npm test  (or: npx tsx --test tests/vet402-negative-poison.test.ts)
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import type { WalletOutcomeRow } from "@/lib/db/outcome-writer";
import {
  applyOutcomeAdjustment,
  EMPTY_OUTCOME_TRUST,
  type OutcomeTrust,
} from "@/lib/scoring/outcome-adjustment";

const CLEAN_SCORE = 82;

function partnerNegative(
  keyId: string,
  outcomeType = "confirmed_fraud",
): WalletOutcomeRow {
  return {
    outcomeType,
    source: `partner:${keyId}`,
    apiKeyId: keyId,
    detectedAt: new Date("2026-08-13T00:00:00Z"),
    evidence: null,
  };
}

function autoOutcome(outcomeType: string): WalletOutcomeRow {
  return {
    outcomeType,
    source: "auto",
    apiKeyId: null,
    detectedAt: new Date("2026-08-13T00:00:00Z"),
    evidence: null,
  };
}

function trust(overrides: Partial<OutcomeTrust> = {}): OutcomeTrust {
  return {
    verifiedCounterparties: overrides.verifiedCounterparties ?? new Set(),
  };
}

// ---- THE ATTACK ------------------------------------------------------------

test("ATTACK: a lone self-authored partner fraud report cannot move the public score", () => {
  const outcomes = [partnerNegative("attacker-free-key")];
  const result = applyOutcomeAdjustment(CLEAN_SCORE, outcomes, EMPTY_OUTCOME_TRUST);

  assert.equal(result.score, CLEAN_SCORE, "the score must be untouched by an unverified single report");
  assert.equal(result.adjustment, 0);
  assert.deepEqual(result.trustedNegativeTypes, [], "nothing about this report is trusted");
  assert.deepEqual(result.uncorroboratedNegativeTypes, ["confirmed_fraud"], "it is retained, not discarded");
});

for (const reporters of [2, 3, 10, 200]) {
  test(`${reporters} reporters with no payment to the wallet leave the public score as measured`, () => {
    const outcomes = Array.from({ length: reporters }, (_, i) =>
      partnerNegative(`key-${i}`, i % 2 === 0 ? "confirmed_fraud" : "chargeback_dispute"),
    );
    const result = applyOutcomeAdjustment(CLEAN_SCORE, outcomes, EMPTY_OUTCOME_TRUST);
    assert.equal(result.score, CLEAN_SCORE);
    assert.equal(result.adjustment, 0);
    assert.deepEqual(result.trustedNegativeTypes, []);
    assert.deepEqual([...result.uncorroboratedNegativeTypes].sort(), ["chargeback_dispute", "confirmed_fraud"]);
  });
}

// ---- LEGITIMATE NEGATIVES STILL BITE ---------------------------------------

test("a verified counterparty's single fraud report DOES cap the score", () => {
  const outcomes = [partnerNegative("real-counterparty")];
  const result = applyOutcomeAdjustment(
    CLEAN_SCORE,
    outcomes,
    trust({ verifiedCounterparties: new Set(["real-counterparty"]) }),
  );
  assert.equal(result.score, 15, "a reporter who actually paid the wallet is trusted on its own");
  assert.deepEqual(result.trustedNegativeTypes, ["confirmed_fraud"]);
  assert.deepEqual(result.uncorroboratedNegativeTypes, []);
});

test("REGRESSION: an auto-detected rug_pull_outflow still caps at 15", () => {
  const result = applyOutcomeAdjustment(CLEAN_SCORE, [autoOutcome("rug_pull_outflow")], EMPTY_OUTCOME_TRUST);
  assert.equal(result.score, 15, "chain-observed negatives are trusted, unchanged from before");
  assert.deepEqual(result.trustedNegativeTypes, ["rug_pull_outflow"]);
});

test("one verified counterparty among many reporters caps the score, with its own type only", () => {
  const outcomes = [
    partnerNegative("k1", "chargeback_dispute"),
    partnerNegative("k2", "chargeback_dispute"),
    partnerNegative("paid", "confirmed_fraud"),
  ];
  const result = applyOutcomeAdjustment(CLEAN_SCORE, outcomes, trust({ verifiedCounterparties: new Set(["paid"]) }));
  assert.equal(result.score, 15);
  assert.deepEqual(result.trustedNegativeTypes, ["confirmed_fraud"]);
  assert.deepEqual(result.uncorroboratedNegativeTypes, ["chargeback_dispute"]);
});

// ---- POSITIVES / MIXTURES --------------------------------------------------

test("REGRESSION: an auto positive still adds +8", () => {
  const result = applyOutcomeAdjustment(70, [autoOutcome("sustained_healthy_activity")], EMPTY_OUTCOME_TRUST);
  assert.equal(result.score, 78);
  assert.deepEqual(result.positiveTypes, ["sustained_healthy_activity"]);
});

test("a trusted negative beats a positive (cap wins)", () => {
  const outcomes = [autoOutcome("sustained_healthy_activity"), autoOutcome("rug_pull_outflow")];
  const result = applyOutcomeAdjustment(90, outcomes, EMPTY_OUTCOME_TRUST);
  assert.equal(result.score, 15, "a real negative outranks a positive");
});

test("an UNCORROBORATED negative does not block a positive from applying", () => {
  // A lone unverified fraud report sits alongside a chain-earned positive. The
  // positive is real, the negative is unproven → +8 applies, negative disclosed.
  const outcomes = [autoOutcome("sustained_healthy_activity"), partnerNegative("lone-key")];
  const result = applyOutcomeAdjustment(70, outcomes, EMPTY_OUTCOME_TRUST);
  assert.equal(result.score, 78, "an unproven accusation cannot cancel earned standing");
  assert.deepEqual(result.uncorroboratedNegativeTypes, ["confirmed_fraud"]);
  assert.deepEqual(result.positiveTypes, ["sustained_healthy_activity"]);
});

test("no outcomes leaves the score exactly as measured", () => {
  const result = applyOutcomeAdjustment(64, [], EMPTY_OUTCOME_TRUST);
  assert.equal(result.score, 64);
  assert.equal(result.adjustment, 0);
  assert.deepEqual(result.types, []);
});

test("a mix of trusted and uncorroborated negatives caps (the trusted one bites)", () => {
  const outcomes = [
    partnerNegative("verified-key", "confirmed_fraud"),
    partnerNegative("random-key", "chargeback_dispute"),
  ];
  const result = applyOutcomeAdjustment(
    80,
    outcomes,
    trust({ verifiedCounterparties: new Set(["verified-key"]) }),
  );
  assert.equal(result.score, 15);
  assert.deepEqual(result.trustedNegativeTypes, ["confirmed_fraud"]);
  assert.deepEqual(result.uncorroboratedNegativeTypes, ["chargeback_dispute"]);
});
