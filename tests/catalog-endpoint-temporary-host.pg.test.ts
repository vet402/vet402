import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("endpoint on_temporary_host (skipped)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("on_temporary_host 列と countEndpointsOnTemporaryHost", async (t) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const {
      writeEndpointTemporaryHostMeta,
      countEndpointsOnTemporaryHost,
      temporaryHostFlagForResourceKey,
    } = await import("@/lib/observatory/catalog-endpoint-temporary-host");
    const db = getDb()!;
    const tunnelKey = "tunnel.trycloudflare.com/v1";
    const stableKey = "api.stable.example.com/v1";
    const ddl = readFileSync(
      join(process.cwd(), "scripts/sql/2026-12-18-endpoint-on-temporary-host.sql"),
      "utf8",
    );
    await db.execute(sql.raw(ddl));
    t.after(async () => {
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key IN (${tunnelKey}, ${stableKey})`);
    });
    assert.equal(temporaryHostFlagForResourceKey(tunnelKey), true);
    assert.equal(temporaryHostFlagForResourceKey(stableKey), false);
    for (const [key, src] of [
      [tunnelKey, "circle_discovery"],
      [stableKey, "circle_discovery"],
    ] as const) {
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, status)
        VALUES (${key}, ${`https://${key}`}, ${src}, 'active')
        ON CONFLICT (resource_key, source) DO NOTHING`);
    }
    const item = parseCatalogItem({
      resource: `https://${tunnelKey}`,
      accepts: [{ scheme: "exact", network: "eip155:8453", amount: "1", asset: "0xa", payTo: "0x4444444444444444444444444444444444444444" }],
      extensions: { bazaar: { info: { input: { method: "GET" } } } },
    });
    const written = await writeEndpointTemporaryHostMeta(db, [item]);
    assert.equal(written.status, "written");
    const row = await db.execute(
      sql`SELECT on_temporary_host FROM x402_endpoints WHERE resource_key = ${tunnelKey} AND source = 'circle_discovery'`,
    );
    const r = (Array.isArray(row) ? row : (row as { rows: unknown[] }).rows)[0] as { on_temporary_host: boolean };
    assert.equal(r.on_temporary_host, true);
    const n = await countEndpointsOnTemporaryHost(db, sql`WHERE resource_key IN (${tunnelKey}, ${stableKey})`);
    assert.equal(n, 1);
  });
}