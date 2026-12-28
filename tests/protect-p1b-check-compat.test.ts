// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1b-check-compat.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSellerOutput } from "@/lib/mcp/schemas";

/** Fields present before P1b protect_evidence (order-sensitive checks use stable list). */
const LEGACY_CHECK_KEYS = [
  "evidence_age",
  "canonical_url",
  "method",
  "not_in_catalog",
  "recommendation",
  "reason_codes",
  "reasons",
  "refunds",
  "delivery",
  "freshness",
  "l1_purchases",
  "same_host_listings",
  "same_resource_listings",
  "related_listings",
  "listing_sources",
  "note",
  "record_url",
  "diagnose_url",
  "method_url",
  "as_of",
  "truncated",
  "next_action",
  "rules_version",
  "alternatives",
  "inputShapeHash",
] as const;

test("checkSellerOutput still exposes every legacy field and adds optional protect_evidence", () => {
  const shape = checkSellerOutput.shape;
  for (const k of LEGACY_CHECK_KEYS) {
    assert.ok(k in shape, `missing legacy field ${k}`);
  }
  assert.ok("protect_evidence" in shape);
  assert.ok(shape.protect_evidence.isOptional());
});

test("protect_evidence schema is separate from recommendation and reason_codes", () => {
  const shape = checkSellerOutput.shape;
  assert.notEqual(shape.protect_evidence, shape.recommendation);
  assert.notEqual(shape.protect_evidence, shape.reason_codes);
});