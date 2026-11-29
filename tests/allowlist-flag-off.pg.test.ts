import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("allowlist flag-off (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "allowlist-flag-off-test-pepper";

  test("flag off: seller watchlist POST matches origin/main invalid_request", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "0";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { POST } = await import("@/app/api/v1/watchlist/route");
      const { getDb } = await import("@/lib/db/client");
      await getDb()!.execute(sql`TRUNCATE api_keys, watchlist_entries CASCADE`);
      const key = await createApiKey({ name: "flag-off-watch" });
      const res = await POST(
        new NextRequest("http://localhost/api/v1/watchlist", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key.key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ targetType: "seller", target: "api.example.com" }),
        }),
      );
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string; details?: unknown };
      assert.equal(body.error, "invalid_request");
      assert.ok(body.details);
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag off: seller webhook events rejected at registration", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "0";
    try {
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { POST } = await import("@/app/api/v1/webhooks/route");
      const { getDb } = await import("@/lib/db/client");
      await getDb()!.execute(sql`TRUNCATE api_keys, webhooks CASCADE`);
      const key = await createApiKey({ plan: "pro", name: "flag-off-hook" });
      for (const ev of ["seller.listing_changed", "seller.settle_drop", "seller.verdict_changed"] as const) {
        const res = await POST(
          new NextRequest("http://localhost/api/v1/webhooks", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key.key}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ url: "https://hooks.example.com/vet402", events: [ev] }),
          }),
        );
        assert.equal(res.status, 400, ev);
        const body = (await res.json()) as { error: string };
        assert.equal(body.error, "unknown_event", ev);
      }
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
    }
  });

  test("flag off: allowlist-notify cron route returns 200 and processes nothing", async () => {
    const prevFlag = process.env.PAID_CHANGE_NOTIFY;
    const prevCron = process.env.CRON_SECRET;
    process.env.PAID_CHANGE_NOTIFY = "0";
    process.env.CRON_SECRET = "test-cron-secret";
    try {
      const { GET } = await import("@/app/api/cron/allowlist-notify/route");
      const res = await GET(
        new NextRequest("http://localhost/api/cron/allowlist-notify", {
          headers: { authorization: "Bearer test-cron-secret" },
        }),
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; processed: number; skipped?: string };
      assert.equal(body.ok, true);
      assert.equal(body.processed, 0);
      assert.equal(body.skipped, "flag_off");
    } finally {
      if (prevFlag === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = prevFlag;
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
    }
  });
}