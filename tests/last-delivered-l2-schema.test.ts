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