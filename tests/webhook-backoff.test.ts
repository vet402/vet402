import assert from "node:assert/strict";
import { test } from "node:test";
import { webhookTypeForDelistingEvent } from "@/lib/webhooks";
import {
  NOTIFY_RETRY_ATTEMPTS,
  dispatchWithRetry,
  setNotifySleepForTests,
} from "@/lib/observatory/allowlist-notify";

test("a failed delivery is sent again with the same event id, waiting 1s then 2s, and stops after the retries", async () => {
  const waits: number[] = [];
  setNotifySleepForTests(async (ms) => void waits.push(ms));
  try {
    const ids: string[] = [];
    const flags: boolean[] = [];
    const ok = await dispatchWithRetry(
      async (_k, _t, _p, o) => {
        ids.push(o!.eventId!);
        flags.push(o!.countFailure!);
        return [{ ok: false, latencyMs: 1, eventId: o!.eventId! }];
      },
      "key",
      "endpoint.payto_changed",
      {},
      "evt_1",
    );
    assert.equal(ok, false);
    assert.equal(ids.length, NOTIFY_RETRY_ATTEMPTS + 1);
    assert.deepEqual(new Set(ids), new Set(["evt_1"]));
    assert.deepEqual(waits, [1000, 2000]);
    assert.deepEqual(flags, [false, false, true], "only the last try counts as a failure");
  } finally {
    setNotifySleepForTests(null);
  }
});

test("a delivery that succeeds on the second try stops retrying", async () => {
  setNotifySleepForTests(async () => {});
  try {
    let n = 0;
    const ok = await dispatchWithRetry(
      async (_k, _t, _p, o) => [{ ok: ++n >= 2, latencyMs: 1, eventId: o!.eventId! }],
      "key",
      "endpoint.down",
      {},
      "evt_2",
    );
    assert.equal(ok, true);
    assert.equal(n, 2);
  } finally {
    setNotifySleepForTests(null);
  }
});

test("endpoint delisting event types map to endpoint.* webhooks", () => {
  assert.equal(webhookTypeForDelistingEvent("payto_changed"), "endpoint.payto_changed");
  assert.equal(webhookTypeForDelistingEvent("endpoint_down"), "endpoint.down");
  assert.equal(webhookTypeForDelistingEvent("endpoint_recovered"), "endpoint.recovered");
  assert.equal(webhookTypeForDelistingEvent("price_changed"), "endpoint.price_changed");
  assert.equal(webhookTypeForDelistingEvent("delivery_failed"), "delivery.failed");
  assert.equal(webhookTypeForDelistingEvent("delivery_refunded"), "delivery.refunded");
});

test("past the deadline, a failed delivery is not sent again and counts as a failure", async () => {
  setNotifySleepForTests(async () => {});
  try {
    const flags: boolean[] = [];
    const ok = await dispatchWithRetry(
      async (_k, _t, _p, o) => {
        flags.push(o!.countFailure!);
        return [{ ok: false, latencyMs: 1, eventId: o!.eventId! }];
      },
      "key",
      "endpoint.down",
      {},
      "evt_3",
      () => false,
    );
    assert.equal(ok, false);
    assert.deepEqual(flags, [true]);
  } finally {
    setNotifySleepForTests(null);
  }
});
