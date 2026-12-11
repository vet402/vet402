import { test } from "node:test";
import assert from "node:assert/strict";
import { addOpenMonth, ledgerFreshnessNotes, ledgerMonthsToRefresh } from "../scripts/accuracy-ledger";

const NOW = new Date("2026-12-11T12:00:00.000Z");

test("auto months keep the committed months and add the open UTC month", () => {
  const text = JSON.stringify({ months: { "2026-11": {}, "2026-10": {}, "not-a-month": {} } });
  assert.deepEqual(ledgerMonthsToRefresh(text, NOW), ["2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(addOpenMonth(["2026-12"], NOW), ["2026-12"]);
});

test("freshness notes name a stale generatedAt without calling the counts different", () => {
  const committed = {
    generatedAt: "2026-12-01T23:53:54.861Z",
    months: { "2026-10": { n: 1 } },
    total: { n: 1 },
  };
  const fresh = { months: { "2026-10": { n: 1 } }, total: { n: 1 } };
  assert.deepEqual(ledgerFreshnessNotes(committed, fresh, NOW), [
    "committed generatedAt is stale: 2026-12-01T23:53:54.861Z",
  ]);
  assert.deepEqual(
    ledgerFreshnessNotes({ ...committed, generatedAt: "2026-12-10T00:00:00.000Z" }, { months: { "2026-12": {} }, total: { n: 2 } }, NOW),
    ["months differ", "total differs"],
  );
});
