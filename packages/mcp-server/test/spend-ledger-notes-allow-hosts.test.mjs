import test from "node:test";
import assert from "node:assert/strict";
import { spendRuleStoppedNote } from "../dist/spend-ledger-notes.js";
import { refusalTriggersApprovalLink } from "../dist/approval-request.js";

test("host_not_allowed stop note names allowHosts", () => {
  const line = spendRuleStoppedNote("host_not_allowed", { effective: 1, effectiveSource: "env", ceiling: 1 }, undefined, ["spend_rule_refused"]);
  assert.equal(line, "Stopped: this seller's host is not in allowHosts in the owner's rules file.");
});

test("host_not_allowed does not trigger approval link (same as deny_pay_to)", () => {
  assert.equal(refusalTriggersApprovalLink(["spend_rule_refused"], "host_not_allowed"), false);
});