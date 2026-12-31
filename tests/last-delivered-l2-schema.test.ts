import { test } from "node:test";
import assert from "node:assert/strict";
import { lastDeliveredL2SchemaOf } from "@/lib/delivery/last-delivered-l2-schema";

test("lastDeliveredL2SchemaOf reads l2_schema from the delivered row at last_delivered_at", () => {
  const at = "2026-12-10T00:00:00.000Z";
  const rows = [
    { attempted_at: "2026-12-11T00:00:00.000Z", status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "mismatch" },
    { attempted_at: at, status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "match" },
  ];
  assert.equal(lastDeliveredL2SchemaOf(rows, at), "match");
  assert.equal(lastDeliveredL2SchemaOf(rows, null), null);
});

test("lastDeliveredL2SchemaOf keeps the later row inside one millisecond", () => {
  const at = "2026-12-10T00:00:00.123Z";
  const rows = [
    { attempted_at: "2026-12-10T00:00:00.123200Z", status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "match" },
    { attempted_at: "2026-12-10T00:00:00.123400Z", status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "mismatch" },
  ];
  assert.equal(lastDeliveredL2SchemaOf(rows, at), "mismatch");
});

test("lastDeliveredL2SchemaOf returns null when the newest row in the millisecond bucket has no valid l2", () => {
  const at = "2026-12-10T00:00:00.123Z";
  const rows = [
    { attempted_at: "2026-12-10T00:00:00.123100Z", status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "match" },
    { attempted_at: "2026-12-10T00:00:00.123500Z", status: "settled", http_status_paid: 200, payload_non_empty: true, l2_schema: "bogus" },
  ];
  assert.equal(lastDeliveredL2SchemaOf(rows, at), null);
});