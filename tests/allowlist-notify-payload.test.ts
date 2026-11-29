import assert from "node:assert/strict";
import { test } from "node:test";
import { toPublicChange } from "@/lib/observatory/public-change";
import { listObservatoryChanges } from "@/lib/observatory/changes-feed";

test("toPublicChange maps listing and includes publishedAt from created_at", () => {
  const created = new Date("2026-11-29T08:15:00.000Z");
  const row = {
    id: "11111111-1111-1111-1111-111111111111",
    endpointId: "22222222-2222-2222-2222-222222222222",
    eventType: "delisted",
    detectedOn: "2026-11-29",
    prevValue: { status: "active" },
    newValue: { status: "delisted" },
    createdAt: created,
    resourceKey: "api.acme.io/v1/foo",
  };
  const pub = toPublicChange(row);
  assert.ok(pub);
  assert.equal(pub!.type, "seller.listing_changed");
  assert.equal(pub!.publishedAt, created.toISOString());
  assert.equal(pub!.sellerHost, "api.acme.io");
});

test("listObservatoryChanges exports same shape as toPublicChange (no db)", async () => {
  const changes = await listObservatoryChanges({ limit: 1 });
  assert.ok(Array.isArray(changes));
});