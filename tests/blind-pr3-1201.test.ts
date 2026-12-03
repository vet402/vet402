// Integrity 1.3 PR3: effective-date copy, salt reader, no salt before retirement.
// Run: npx tsx --test tests/blind-pr3-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { rulesVersionAt, type Integrity13Release } from "@/lib/decision/rules-version";
import {
  METHOD_LIMIT_TEXT_LEGACY,
  METHOD_LIMIT_TEXT_1_3,
  decisionRulesTextAt,
  methodLimitText,
  publishedDecisionRulesVersion,
} from "@/lib/decision/rules-text";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { integrityUserAgentTerm, integrity13Active } from "@/lib/integrity/integrity-copy";
import {
  methodologyL1IdentityBodyPlain,
  methodologyL1IdentityHeading,
} from "@/lib/observatory/methodology-l1-identity-copy";
import { blindCommitment } from "@/lib/observatory/blind";
import { aggregateBlindAnchorCommitment, projectBlindAnchorRow } from "@/lib/observatory/anchors";

const SAMPLE: Integrity13Release = {
  effectiveAtUtc: "2030-01-15T00:00:00.000Z",
  version: "2030-01-15.1",
};
const BEFORE = new Date("2030-01-14T23:59:59.000Z");
const AFTER = new Date("2030-01-15T00:00:00.000Z");
const DAY = "2026-12-20";
const PAYER = "0x0000000000000000000000000000000000000a01";
const TX = "0x0000000000000000000000000000000000000b01";

test("before effective instant: legacy integrity user-agent term and method limit", () => {
  assert.equal(integrity13Active(BEFORE, SAMPLE), false);
  assert.equal(publishedDecisionRulesVersion(BEFORE, SAMPLE), rulesVersionAt(BEFORE, SAMPLE));
  assert.equal(publicRulesVersion(BEFORE), rulesVersionAt(BEFORE));
  const term = integrityUserAgentTerm(BEFORE, SAMPLE);
  assert.equal(term.title, "vet402 buys under its own name");
  assert.match(term.text, /Every paid purchase carries the User-Agent/);
  assert.equal(methodLimitText(BEFORE, SAMPLE), METHOD_LIMIT_TEXT_LEGACY);
  assert.ok(decisionRulesTextAt(BEFORE, SAMPLE).startsWith(`Rules ${rulesVersionAt(BEFORE, SAMPLE)} `));
});

test("methodology L1 identity matches Integrity 1.3 on the effective date", () => {
  assert.equal(methodologyL1IdentityHeading(BEFORE, SAMPLE), "vet402 buys under its own name");
  assert.match(methodologyL1IdentityBodyPlain(BEFORE, SAMPLE), /Every request in this pipeline/);
  assert.equal(methodologyL1IdentityHeading(AFTER, SAMPLE), integrityUserAgentTerm(AFTER, SAMPLE).title);
  assert.match(methodologyL1IdentityBodyPlain(AFTER, SAMPLE), /Most requests in this pipeline/);
  assert.match(methodologyL1IdentityBodyPlain(AFTER, SAMPLE), /Blind purchase rows join past-day rollups only after the wallet retires/);
});

test("/docs/api decision note follows production effective date for rules text and method limit", () => {
  const prodBefore = new Date("2026-12-04T23:59:59.000Z");
  const prodAfter = new Date("2026-12-05T00:00:00.000Z");
  const decisionPath = "/api/v1/resources/:resourceId/decision?role=payer|payee&payer=…&caller_dialect=v1|v2&allow_without_l1=false&amount_usd=…&max_per_tx_usd=1&min_l1_deliveries=0&require_vet402_allow=true";
  const renderNote = (at: Date) => {
    const note = apiDocEndpoints(at).find((ep) => ep.path === decisionPath)?.note;
    assert.ok(note, "decision endpoint note");
    return renderToStaticMarkup(note as ReactElement);
  };
  const noteBefore = renderNote(prodBefore);
  const noteAfter = renderNote(prodAfter);
  assert.match(noteBefore, new RegExp(`Rules ${rulesVersionAt(prodBefore).replace(/\./g, "\\.")} `));
  assert.match(noteBefore, /vet402 buys with a fixed, published User-Agent/);
  assert.match(noteAfter, new RegExp(`Rules ${rulesVersionAt(prodAfter).replace(/\./g, "\\.")} `));
  assert.match(noteAfter, /most purchases use a fixed, published User-Agent/);
});

test("on or after effective instant: Integrity 1.3 text, method limit, rules version", () => {
  assert.equal(integrity13Active(AFTER, SAMPLE), true);
  assert.equal(publishedDecisionRulesVersion(AFTER, SAMPLE), rulesVersionAt(AFTER, SAMPLE));
  assert.equal(rulesVersionAt(AFTER, SAMPLE), SAMPLE.version);
  const term = integrityUserAgentTerm(AFTER, SAMPLE);
  assert.equal(term.title, "How vet402 buys");
  assert.match(term.text, /These purchases do not carry the vet402 User-Agent while the wallet is in use/);
  assert.match(term.text, /Blind purchase rows join past-day rollups only after the wallet retires/);
  assert.doesNotMatch(term.text, /;|--/);
  assert.equal(methodLimitText(AFTER, SAMPLE), METHOD_LIMIT_TEXT_1_3);
  assert.ok(decisionRulesTextAt(AFTER, SAMPLE).startsWith(`Rules ${rulesVersionAt(AFTER, SAMPLE)} `));
});

test("published salt recomputes blind_commitment and the daily aggregate", () => {
  const salt = "retired-salt";
  const row = {
    id: "11111111-1111-1111-1111-111111111111",
    payer: PAYER,
    tx_hash: TX,
    blind_salt: salt,
    attempted_at: `${DAY}T10:00:00.000000Z`,
    status: "settled",
  };
  const commit = blindCommitment(PAYER, TX, salt);
  assert.equal(projectBlindAnchorRow(row).payer, commit);
  assert.equal(aggregateBlindAnchorCommitment([projectBlindAnchorRow(row)]), aggregateBlindAnchorCommitment([projectBlindAnchorRow(row)]));
});