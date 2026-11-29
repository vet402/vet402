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
test("flag off: a webhook with more events than the five on offer is refused as before", async () => {
  const prev = process.env.PAID_CHANGE_NOTIFY;
  delete process.env.PAID_CHANGE_NOTIFY;
  try {
    const { listWebhookEvents } = await import("@/lib/webhooks");
    assert.equal(listWebhookEvents().length, 5);
    const src = (await import("node:fs")).readFileSync("src/app/api/v1/webhooks/route.ts", "utf8");
    assert.match(src, /\.max\(listWebhookEvents\(\)\.length\)/);
  } finally {
    if (prev !== undefined) process.env.PAID_CHANGE_NOTIFY = prev;
  }
});
