// Webhook registration caps events by listWebhookEvents().length (5 off, 8 on).
// TEST_DATABASE_URL required for API key auth on POST /api/v1/webhooks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { CORE_WEBHOOK_EVENTS } from "@/lib/webhooks";

const TEST_DB = process.env.TEST_DATABASE_URL;
const CORE = [...CORE_WEBHOOK_EVENTS];
const SELLER = ["seller.listing_changed", "seller.settle_drop", "seller.verdict_changed"] as const;
// 2026-11-30 A-L10: endpoint.* の 4 語も旗が ON のときだけ購読できる。
const ENDPOINT = ["endpoint.payto_changed", "endpoint.down", "endpoint.recovered", "endpoint.price_changed"] as const;
const DELIVERY = ["delivery.failed", "delivery.refunded"] as const;

if (!TEST_DB) {
  test("webhooks events cap (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "webhooks-events-cap-pepper";

  async function proKey() {
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { getDb } = await import("@/lib/db/client");
    await getDb()!.execute(sql`TRUNCATE api_keys, webhooks CASCADE`);
    return createApiKey({ plan: "pro", name: "events-cap" });
  }

  function post(key: string, events: string[]) {
    return new NextRequest("http://localhost/api/v1/webhooks", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://hooks.example.com/vet402", events }),
    });
  }

  test("PAID_CHANGE_NOTIFY off: six event names (duplicate) is 400; five distinct pass schema", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "0";
    try {
      const { POST } = await import("@/app/api/v1/webhooks/route");
      const key = await proKey();
      const six = [...CORE, CORE[0]!];
      assert.equal(six.length, 6);
      const bad = await POST(post(key.key, six));
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error, "invalid_request");

      const ok = await POST(post(key.key, CORE));
      assert.equal(ok.status, 201, await ok.text());
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });

  test("PAID_CHANGE_NOTIFY on: the fourteen distinct events pass schema; fifteen is 400", async () => {
    const prev = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const { POST } = await import("@/app/api/v1/webhooks/route");
      const key = await proKey();
      const all = [...CORE, ...SELLER, ...ENDPOINT, ...DELIVERY];
      assert.equal(all.length, 14);
      const ok = await POST(post(key.key, all));
      assert.equal(ok.status, 201, await ok.text());

      const overflow = [...all, CORE[0]!];
      assert.equal(overflow.length, 15);
      const bad = await POST(post(key.key, overflow));
      assert.equal(bad.status, 400);
      assert.equal((await bad.json()).error, "invalid_request");
    } finally {
      if (prev === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prev;
    }
  });
}