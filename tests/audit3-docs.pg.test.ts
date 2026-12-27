// audit3-docs pg checks: monthly freeze CSV export slot; API key insert cap under concurrency.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("audit3-docs pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("monthly freeze CSV honors export slot", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { acquireExportSlot, EXPORT_SLOT_KEY } = await import("@/lib/api/export-guard");
    const db = getDb()!;
    await db.execute(sql`DELETE FROM ip_rate_limits WHERE bucket_key = ${EXPORT_SLOT_KEY}`);
    const held = await acquireExportSlot();
    assert.equal(held.ok, true);
    try {
      const { NextRequest } = await import("next/server");
      const route = await import("@/app/api/v1/reports/csv/[month]/route");
      const res = await route.GET(
        new NextRequest("https://vet402.com/api/v1/reports/csv/2026-01", { headers: { "x-real-ip": "203.0.113.88" } }),
        { params: Promise.resolve({ month: "2026-01" }) },
      );
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), "5");
      assert.deepEqual(await res.json(), { error: "export_busy" });
    } finally {
      if (held.ok) await held.release();
    }
  });

  test("createApiKey allows only one insert when nine keys already exist", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { createApiKey, countActiveKeysForOwner, MAX_KEYS_PER_OWNER } = await import("@/lib/db/api-keys");
    const { ensureOwnerUserId } = await import("@/lib/db/api-keys");
    const db = getDb()!;
    const ownerId = crypto.randomUUID();
    const first = await createApiKey({ userId: ownerId });
    const userId = await ensureOwnerUserId(first.id);
    for (let i = 0; i < MAX_KEYS_PER_OWNER - 2; i++) {
      await createApiKey({ userId });
    }
    assert.equal(await countActiveKeysForOwner(userId), MAX_KEYS_PER_OWNER - 1);
    const results = await Promise.allSettled([createApiKey({ userId }), createApiKey({ userId })]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const fail = results.filter((r) => r.status === "rejected");
    assert.equal(ok.length, 1);
    assert.equal(fail.length, 1);
    assert.equal((fail[0] as PromiseRejectedResult).reason?.message ?? String(fail[0]), "key_limit_reached");
    assert.equal(await countActiveKeysForOwner(userId), MAX_KEYS_PER_OWNER);
    await db.execute(sql`DELETE FROM api_keys WHERE user_id = ${userId}::uuid`);
  });
}
