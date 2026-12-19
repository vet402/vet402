// ============================================================
// Usebuy gateway catalog — sync と幽霊行の reconcile（ローカル DB のみ）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql, eq } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { syncUsebuyCatalog } from "@/lib/observatory/usebuy-catalog";
import { USEBUY_CATALOG_SOURCE } from "@/lib/observatory/listing-sources";
import { pickBestEndpointRow } from "@/lib/answer/pick";
import { resourceId as toResourceId } from "@/lib/ids/canonical";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE = join(process.cwd(), "tests/fixtures/usebuy-catalog-sample.json");

if (!TEST_DB) {
  test("usebuy catalog (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const GHOST = "gateway.usebuy.ai/v1/social/x/posts/search";
  const LIVE = "gateway.usebuy.ai/v1/social/youtube/videos/search";
  const TODAY = "2031-06-01";

  const baseRow = {
    resourceUrl: `https://${GHOST}`,
    method: "POST" as const,
    network: "eip155:42220",
    payTo: "0x20faaCA5F980E29639A0FCC6dcA6988E18ed333B",
    priceAmount: "5000",
    priceAsset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
    status: "active" as const,
    canonicalUrl: `https://${GHOST}`,
    resourceId: toResourceId("POST", `https://${GHOST}`),
  };

  test("完全な catalog 同期のあと、一覧に無い x/posts/search の別 source 行は delisted になる", async () => {
    const db = getDb();
    assert.ok(db);
    await db.execute(sql`
      TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events CASCADE
    `);
    await db.insert(x402Endpoints).values([
      { ...baseRow, resourceKey: GHOST, source: "celo_discovery" },
      { ...baseRow, resourceKey: GHOST, source: "402index" },
      {
        ...baseRow,
        resourceKey: LIVE,
        resourceUrl: `https://${LIVE}`,
        canonicalUrl: `https://${LIVE}`,
        resourceId: toResourceId("POST", `https://${LIVE}`),
        source: "celo_discovery",
      },
    ]);

    const body = readFileSync(FIXTURE, "utf8");
    const fetchResult = {
      items: (await import("@/lib/observatory/usebuy-catalog")).parseUsebuyCatalogCapabilities(JSON.parse(body)),
      totalCount: 2,
      fetchedCount: 2,
      complete: true as const,
    };

    await syncUsebuyCatalog({ fetchResult, today: TODAY });

    const ghosts = await db
      .select({ source: x402Endpoints.source, status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.resourceKey, GHOST));
    assert.equal(ghosts.length, 2);
    for (const row of ghosts) {
      assert.equal(row.status, "delisted", row.source);
    }

    const catalogRows = await db
      .select({ status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.source, USEBUY_CATALOG_SOURCE));
    assert.equal(catalogRows.filter((r) => r.status === "active").length, 2);

    const pickRows = await db
      .select({
        status: x402Endpoints.status,
        first_seen_key: sql<string | null>`to_char(first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        observatory_id: sql<string>`id::text`,
      })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.resourceId, toResourceId("POST", `https://${GHOST}`)));
    assert.equal(pickBestEndpointRow(pickRows)?.status, "delisted");
  });
}