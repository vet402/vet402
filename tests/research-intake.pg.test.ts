// WO-8: stored answers carry no name, email or IP.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("research intake DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("one submission is one row with only the answers, the quote flag and the time", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { parseIntakeForm, storeIntakeAnswers } = await import("@/lib/research/intake");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE research_intake_answers`);
    const parsed = parseIntakeForm((n) => ({ q2: "paid $5, got a 503", email: "x@y.z" } as Record<string, string>)[n] ?? null);
    assert.ok(parsed.ok);
    assert.equal(await storeIntakeAnswers(parsed.answers, parsed.quoteOk), true);
    const res = (await db.execute(sql`SELECT * FROM research_intake_answers`)) as unknown;
    const rows = (Array.isArray(res) ? res : (res as { rows: Record<string, unknown>[] }).rows) as Record<string, unknown>[];
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]!).sort(), ["answers", "created_at", "id", "quote_ok"]);
    assert.deepEqual(rows[0]!.answers, { q2: "paid $5, got a 503" });
  });

  test("the form's rate limit stores no readable IP address", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { consumeIpRateLimit } = await import("@/lib/api/ip-rate-limit");
    const { intakeRateLimitKey } = await import("@/lib/research/intake");
    const db = getDb()!;
    for (const ip of ["203.0.113.7", "2001:db8:1:2:3:4:5:6"]) {
      await consumeIpRateLimit(intakeRateLimitKey(ip), 3, 60_000);
      const res = (await db.execute(sql`SELECT bucket_key FROM ip_rate_limits WHERE bucket_key LIKE 'research_intake:%'`)) as unknown;
      const rows = (Array.isArray(res) ? res : (res as { rows: { bucket_key: string }[] }).rows) as { bucket_key: string }[];
      assert.ok(rows.length > 0);
      for (const r of rows) {
        assert.ok(!r.bucket_key.includes("203.0.113") && !r.bucket_key.includes("2001:db8"), r.bucket_key);
      }
    }
    await db.execute(sql`DELETE FROM ip_rate_limits WHERE bucket_key LIKE 'research_intake:%'`);
  });
}
