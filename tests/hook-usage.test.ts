import { test } from "node:test";
import assert from "node:assert/strict";
import { hookUsageChainOf, hookUsageNetworkForCount } from "@/lib/api/hook-usage";
import { publishMonthlyRelations } from "@/lib/api/decision-usage";

test("hookUsageNetworkForCount ignores catalog capture and prefers selected_network", () => {
  assert.equal(hookUsageNetworkForCount("eip155:42220", null), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("celo", "eip155:8453"), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("???", "eip155:42220"), "");
  assert.equal(hookUsageNetworkForCount(undefined, "celo"), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("", null), "");
});

test("hookUsageChainOf counts only fresh recommendations with a chain", () => {
  const body = { recommendation: "ALLOW", not_in_catalog: false };
  assert.equal(hookUsageChainOf(200, body, "eip155:42220"), "eip155:42220");
  assert.equal(hookUsageChainOf(200, body, "celo"), "eip155:42220");
  assert.equal(hookUsageChainOf(200, { recommendation: null }, "eip155:42220"), "");
  assert.equal(hookUsageChainOf(200, body, ""), "");
  assert.equal(hookUsageChainOf(400, body, "eip155:42220"), "");
  assert.equal(hookUsageChainOf(200, { recommendation: "ALLOW", not_in_catalog: true }, "eip155:42220"), "");
});

test("publishMonthlyRelations exposes decision and hook call counts separately", () => {
  const rows = publishMonthlyRelations([
    { relation: "external", owners: 4, calls: 10, hook_calls: 3 },
    { relation: "unclassified", owners: 4, calls: 0, hook_calls: 0 },
  ]);
  const external = rows.find((r) => r.owner_relation === "external");
  assert.deepEqual(external, { owner_relation: "external", owners: 4, calls: 10, hook_calls: 3 });
  const unclassified = rows.find((r) => r.owner_relation === null);
  assert.deepEqual(unclassified, { owner_relation: null, owners: 4 });
});