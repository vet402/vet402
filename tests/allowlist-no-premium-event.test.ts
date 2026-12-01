import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PUBLIC_CHANGE_TYPES } from "@/lib/observatory/public-change";
import {
  SELLER_CHANGE_WEBHOOK_EVENTS,
  ENDPOINT_CHANGE_WEBHOOK_EVENTS,
  DELIVERY_CHANGE_WEBHOOK_EVENTS,
  webhookTypeForDelistingEvent,
} from "@/lib/webhooks";

test("allow-list webhook types match public change types", () => {
  const fromDb = new Set(
  ([
    "delisted",
    "relisted",
    "settle_drop",
    "verdict_changed",
    "payto_changed",
    "endpoint_down",
    "endpoint_recovered",
    "price_changed",
    "delivery_failed",
    "delivery_refunded",
  ] as const).map((t) => webhookTypeForDelistingEvent(t)),
  );
  for (const t of PUBLIC_CHANGE_TYPES) assert.ok(fromDb.has(t), t);
  // 2026-11-30 A-L10: 公開の changes と、見張りの Webhook で購読できる語は同じ集合（売り手の語と endpoint の語）。
  assert.deepEqual(
    [...SELLER_CHANGE_WEBHOOK_EVENTS, ...ENDPOINT_CHANGE_WEBHOOK_EVENTS, ...DELIVERY_CHANGE_WEBHOOK_EVENTS].sort(),
    [...PUBLIC_CHANGE_TYPES].sort(),
  );
});

test("allowlist-notify only reads x402_delisting_events", () => {
  const src = readFileSync(new URL("../src/lib/observatory/allowlist-notify.ts", import.meta.url), "utf8");
  assert.match(src, /x402DelistingEvents/);
  assert.doesNotMatch(src, /dispatchWebhookEvent\([^)]*,\s*"(?!seller\.)/);
});