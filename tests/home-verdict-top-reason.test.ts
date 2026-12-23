// Home verdict sample table: headline reason per recommendation (2026-12-23).
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeVerdictTopReason } from "@/lib/decision/home-verdict-top-reason";

test("BLOCK picks a block reason ahead of l0_pass", () => {
  const codes = ["l0_pass", "l1_delivered", "l2_mismatch", "l2_mismatch_unexplained"] as const;
  assert.equal(homeVerdictTopReason("BLOCK", codes, { n_paid_undelivered_seller_side_since_last_delivery: 0 }), "l2_mismatch");
});

test("ALLOW picks delivery before l0_pass", () => {
  assert.equal(homeVerdictTopReason("ALLOW", ["l0_pass", "l1_delivered", "l2_conform"]), "l1_delivered");
});

test("unknown code falls back to the first entry", () => {
  assert.equal(homeVerdictTopReason("WARN", ["custom_reason_xyz", "l0_pass"]), "custom_reason_xyz");
});

test("BLOCK skips an undelivered payment that is too few to decide on its own", () => {
  const codes = ["l1_paid_not_delivered", "l2_mismatch"];
  assert.equal(homeVerdictTopReason("BLOCK", codes, { n_paid_undelivered_seller_side_since_last_delivery: 1 }), "l2_mismatch");
  assert.equal(homeVerdictTopReason("BLOCK", codes, { n_paid_undelivered_seller_side_since_last_delivery: 2 }), "l1_paid_not_delivered");
});
