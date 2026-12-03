// Integrity 1.3: INTEGRITY_1_3_RELEASE is the single switch (null = hold).
// Run: npx tsx --test tests/integrity13-release-schedule.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  INTEGRITY_1_3_RELEASE,
  anchorDayUsesBlindCommit,
  blindCommitFromDay,
  integrity13ActiveAt,
  rulesVersionAt,
  type Integrity13Release,
} from "@/lib/decision/rules-version";
import { blindPurchasesDateGateOpen, blindPurchasesBaseEligible, BLIND_PURCHASES_FLAG_ENV, BLIND_WALLET_KEY_ENV, HIDDEN_SAMPLE_SHARE_ENV } from "@/lib/observatory/blind-purchase";
import { integrityUserAgentTerm } from "@/lib/integrity/integrity-copy";
import { methodLimitText, METHOD_LIMIT_TEXT_LEGACY, METHOD_LIMIT_TEXT_1_3, decisionRulesTextAt } from "@/lib/decision/rules-text";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { methodologyL1IdentityHeading } from "@/lib/observatory/methodology-l1-identity-copy";
const PRIOR = "2026-11-30.1";
const HOLD_AFTER = new Date("2030-01-01T00:00:00.000Z");

/** 試験専用の任意の発効日（本番の INTEGRITY_1_3_RELEASE とは別）。 */
const SAMPLE: Integrity13Release = {
  effectiveAtUtc: "2030-06-01T00:00:00.000Z",
  version: "2030-06-01.1",
};
const SAMPLE_BEFORE = new Date("2030-05-31T23:59:59.000Z");
const SAMPLE_AFTER = new Date("2030-06-01T00:00:00.000Z");

test("production hold: INTEGRITY_1_3_RELEASE is null", () => {
  assert.equal(INTEGRITY_1_3_RELEASE, null);
});

test("hold: rules version and public surfaces stay on 2026-11-30.1", () => {
  const before = new Date("2026-12-14T23:59:59.000Z");
  const after = new Date("2026-12-15T00:00:00.000Z");
  assert.equal(rulesVersionAt(before), PRIOR);
  assert.equal(rulesVersionAt(after), PRIOR);
  assert.equal(rulesVersionAt(HOLD_AFTER), PRIOR);
  assert.equal(publicRulesVersion(after), PRIOR);
  assert.equal(integrity13ActiveAt(after), false);
  assert.equal(blindCommitFromDay(), null);
  assert.equal(anchorDayUsesBlindCommit("2030-06-01"), false);
  assert.equal(blindPurchasesDateGateOpen(after), false);
});

test("scheduled release: one line flips rules version, integrity, method limit, purchase gate", () => {
  assert.equal(rulesVersionAt(SAMPLE_BEFORE, SAMPLE), PRIOR);
  assert.equal(rulesVersionAt(SAMPLE_AFTER, SAMPLE), SAMPLE.version);
  assert.equal(publicRulesVersion(SAMPLE_AFTER), PRIOR, "live readers use production INTEGRITY_1_3_RELEASE only");
  assert.equal(integrity13ActiveAt(SAMPLE_BEFORE, SAMPLE), false);
  assert.equal(integrity13ActiveAt(SAMPLE_AFTER, SAMPLE), true);
  assert.equal(blindCommitFromDay(SAMPLE), "2030-06-01");
  assert.equal(anchorDayUsesBlindCommit("2030-05-31", SAMPLE), false);
  assert.equal(anchorDayUsesBlindCommit("2030-06-01", SAMPLE), true);
  assert.equal(blindPurchasesDateGateOpen(SAMPLE_BEFORE, SAMPLE), false);
  assert.equal(blindPurchasesDateGateOpen(SAMPLE_AFTER, SAMPLE), true);

  assert.equal(integrityUserAgentTerm(SAMPLE_BEFORE, SAMPLE).title, "vet402 buys under its own name");
  assert.equal(integrityUserAgentTerm(SAMPLE_AFTER, SAMPLE).title, "How vet402 buys");
  assert.equal(methodologyL1IdentityHeading(SAMPLE_BEFORE, SAMPLE), "vet402 buys under its own name");
  assert.equal(methodologyL1IdentityHeading(SAMPLE_AFTER, SAMPLE), "How vet402 buys");
  assert.equal(methodLimitText(SAMPLE_BEFORE, SAMPLE), METHOD_LIMIT_TEXT_LEGACY);
  assert.equal(methodLimitText(SAMPLE_AFTER, SAMPLE), METHOD_LIMIT_TEXT_1_3);
  assert.ok(decisionRulesTextAt(SAMPLE_AFTER, SAMPLE).startsWith(`Rules ${SAMPLE.version} `));

  const envOn = {
    ...process.env,
    [BLIND_PURCHASES_FLAG_ENV]: "true",
    [HIDDEN_SAMPLE_SHARE_ENV]: "1",
    [BLIND_WALLET_KEY_ENV]: "0x2222222222222222222222222222222222222222222222222222222222222222",
  };
  assert.equal(blindPurchasesBaseEligible(envOn, SAMPLE_BEFORE, SAMPLE), false);
  assert.equal(blindPurchasesBaseEligible(envOn, SAMPLE_AFTER, SAMPLE), true);
});
test("the 1.3 Integrity text names the release date it switched on, not a fixed day", () => {
  const term = integrityUserAgentTerm(SAMPLE_AFTER, SAMPLE);
  assert.ok(term.text.includes(`Changed on ${SAMPLE.effectiveAtUtc.slice(0, 10)}.`));
  assert.doesNotMatch(term.text, /2026-12-15/);
});
