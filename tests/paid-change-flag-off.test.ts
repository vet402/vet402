import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyAllowlistChanges } from "@/lib/observatory/allowlist-notify";

test("allowlist cron does nothing when PAID_CHANGE_NOTIFY is off", async () => {
  const prev = process.env.PAID_CHANGE_NOTIFY;
  process.env.PAID_CHANGE_NOTIFY = "0";
  const summary = await notifyAllowlistChanges();
  assert.equal(summary.processed, 0);
  assert.equal(summary.dispatched, 0);
  process.env.PAID_CHANGE_NOTIFY = prev;
});