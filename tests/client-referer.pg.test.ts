import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("client referer (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("client_referer_daily counts host per day and route, caps distinct hosts into (other)", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { upsertClientReferer, MAX_REFERER_HOSTS_PER_DAY } = await import("@/lib/api/client-referer");
    const db = getDb()!;
    await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql/2026-12-07-client-referer-daily.sql"), "utf8")));
    await db.execute(sql`TRUNCATE client_referer_daily`);
    const now = new Date("2026-12-07T10:00:00Z");
    await upsertClientReferer("rest:check", "shop.example.com", now);
    await upsertClientReferer("rest:check", "shop.example.com", now);
    await upsertClientReferer("resolve", "shop.example.com", now);
    for (let i = 1; i < MAX_REFERER_HOSTS_PER_DAY; i++) await upsertClientReferer("rest:check", `h${i}.example`, now);
    await upsertClientReferer("rest:check", "late.example", now);
    await upsertClientReferer("rest:check", "(none)", now);
    const raw = await db.execute(sql`SELECT route, referer_host, count::int AS count FROM client_referer_daily ORDER BY 1, 2`);
    const rows = [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { route: string; referer_host: string; count: number }[])];
    const get = (r: string, h: string) => rows.find((x) => x.route === r && x.referer_host === h)?.count;
    assert.equal(get("rest:check", "shop.example.com"), 2);
    assert.equal(get("resolve", "shop.example.com"), 1);
    assert.equal(get("rest:check", "late.example"), undefined);
    assert.equal(get("rest:check", "(other)"), 1);
    assert.equal(get("rest:check", "(none)"), 1);
    const cols = await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'client_referer_daily' ORDER BY 1`);
    const names = [...((Array.isArray(cols) ? cols : ((cols as { rows?: unknown[] }).rows ?? [])) as { column_name: string }[])].map((c) => c.column_name);
    assert.deepEqual(names, ["count", "day", "referer_host", "route"]);
  });
}
