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

test("an unknown code is not shown as the reason", () => {
  assert.equal(homeVerdictTopReason("WARN", ["l0_pass", "custom_reason_xyz"]), null);
  assert.equal(homeVerdictTopReason("BLOCK", ["custom_reason_xyz"], { n_paid_undelivered_seller_side_since_last_delivery: 0 }), null);
});

test("no reason is shown when no code explains the recommendation", () => {
  assert.equal(homeVerdictTopReason("WARN", ["l0_pass", "l1_delivered"]), null);
  for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) assert.equal(homeVerdictTopReason(rec, []), null);
});

test("BLOCK skips an undelivered payment that is too few to decide on its own", () => {
  const codes = ["l1_paid_not_delivered", "l2_mismatch"];
  assert.equal(homeVerdictTopReason("BLOCK", codes, { n_paid_undelivered_seller_side_since_last_delivery: 1 }), "l2_mismatch");
  assert.equal(homeVerdictTopReason("BLOCK", codes, { n_paid_undelivered_seller_side_since_last_delivery: 2 }), "l1_paid_not_delivered");
});
