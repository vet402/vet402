// ============================================================
// Usebuy gateway catalog — sync と幽霊行の reconcile（ローカル DB のみ）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql, eq, and } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { getDb } from "@/lib/db/client";
import { x402CatalogSnapshots, x402Endpoints } from "@/lib/db/schema";
import { finishUsebuyCatalogFetch, syncUsebuyCatalog } from "@/lib/observatory/usebuy-catalog";
import { USEBUY_CATALOG_SOURCE } from "@/lib/observatory/listing-sources";
import { pickBestEndpointRow } from "@/lib/answer/pick";
import { resourceId as toResourceId } from "@/lib/ids/canonical";
import type { CatalogFetchResult } from "@/lib/observatory/catalog-source";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE = join(process.cwd(), "tests/fixtures/usebuy-catalog-sample.json");

if (!TEST_DB) {
  test("usebuy catalog (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const GHOST = "gateway.usebuy.ai/v1/social/x/posts/search";
  const LIVE = "gateway.usebuy.ai/v1/social/youtube/videos/search";
  const REDDIT = "gateway.usebuy.ai/v1/social/reddit/posts/search";
  const TODAY = "2031-06-01";
  const YDAY = "2031-05-31";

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

  const liveRow = {
    ...baseRow,
    resourceKey: LIVE,
    resourceUrl: `https://${LIVE}`,
    canonicalUrl: `https://${LIVE}`,
    resourceId: toResourceId("POST", `https://${LIVE}`),
  };

  async function seedGhosts(db: NonNullable<ReturnType<typeof getDb>>) {
    await db.execute(sql`
      TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events CASCADE
    `);
    await db.insert(x402Endpoints).values([
      { ...baseRow, resourceKey: GHOST, source: "celo_discovery" },
      { ...baseRow, resourceKey: GHOST, source: "402index" },
      { ...liveRow, source: "celo_discovery" },
    ]);
  }

  async function seedCatalogWithYesterdaySnapshot(db: NonNullable<ReturnType<typeof getDb>>) {
    await db.execute(sql`
      TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_delisting_events CASCADE
    `);
    await db.insert(x402Endpoints).values([
      { ...liveRow, source: USEBUY_CATALOG_SOURCE },
      {
        ...liveRow,
        resourceKey: REDDIT,
        resourceUrl: `https://${REDDIT}`,
        canonicalUrl: `https://${REDDIT}`,
        resourceId: toResourceId("POST", `https://${REDDIT}`),
        source: USEBUY_CATALOG_SOURCE,
      },
    ]);
    await db.insert(x402CatalogSnapshots).values({
      snapshotDate: YDAY,
      source: USEBUY_CATALOG_SOURCE,
      totalCount: 2,
      fetchedCount: 2,
      complete: true,
      resourceKeys: [LIVE, REDDIT],
    });
  }

  function assertAllActive(rows: { status: string }[]) {
    for (const row of rows) assert.equal(row.status, "active", JSON.stringify(row));
  }

  const incompleteFetchCases: { name: string; fetchResult: CatalogFetchResult }[] = [
    {
      name: "fetch 失敗 (complete=false)",
      fetchResult: {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_failed",
        lastPageError: "503",
      },
    },
    {
      name: "タイムアウト相当 (complete=false)",
      fetchResult: {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_failed",
        lastPageError: "network_or_timeout",
      },
    },
    {
      name: "200 だが形欠け (page_shape)",
      fetchResult: {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_shape",
      },
    },
    {
      name: "200 だがパース 0 件 (page_shape)",
      fetchResult: finishUsebuyCatalogFetch({
        payment: {
          payTo: "0x" + "2".repeat(40),
          chainId: 42220,
          scheme: "exact",
          network: "celo",
          tokens: [{ asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" }],
        },
        capabilities: [],
      }),
    },
    {
      name: "パース不能相当 (complete=false 注入)",
      fetchResult: {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_failed",
        lastPageError: "unreadable_body",
      },
    },
  ];

  for (const { name, fetchResult } of incompleteFetchCases) {
    test(`不完全取得: ${name} — 幽霊行は 1 行も delist しない`, async () => {
      const db = getDb();
      assert.ok(db);
      await seedGhosts(db);
      await syncUsebuyCatalog({ fetchResult, today: TODAY });
      const ghosts = await db
        .select({ source: x402Endpoints.source, status: x402Endpoints.status })
        .from(x402Endpoints)
        .where(eq(x402Endpoints.resourceKey, GHOST));
      assert.equal(ghosts.length, 2);
      assertAllActive(ghosts);
      const live = await db
        .select({ status: x402Endpoints.status })
        .from(x402Endpoints)
        .where(and(eq(x402Endpoints.resourceKey, LIVE), eq(x402Endpoints.source, "celo_discovery")));
      assert.equal(live.length, 1);
      assert.equal(live[0]?.status, "active");
    });

    test(`不完全取得: ${name} — usebuy_catalog 行も delist しない`, async () => {
      const db = getDb();
      assert.ok(db);
      await seedCatalogWithYesterdaySnapshot(db);
      await syncUsebuyCatalog({ fetchResult, today: TODAY });
      const catalog = await db
        .select({ resourceKey: x402Endpoints.resourceKey, status: x402Endpoints.status })
        .from(x402Endpoints)
        .where(eq(x402Endpoints.source, USEBUY_CATALOG_SOURCE));
      assert.equal(catalog.length, 2);
      assertAllActive(catalog);
    });
  }

  test("売り手が available と書いた口は、値段が読めなくても別 source の行を閉じない。available=false は閉じる", async () => {
    const db = getDb();
    assert.ok(db);
    await seedGhosts(db);
    const body = JSON.parse(readFileSync(FIXTURE, "utf8")) as { capabilities: { url: string; available: boolean; price?: unknown }[] };
    const live = body.capabilities.find((c) => c.url === `https://${LIVE}`);
    assert.ok(live);
    delete live.price;
    const fetchResult = finishUsebuyCatalogFetch(body);
    assert.ok(!fetchResult.items.some((i) => i.resourceKey === LIVE));
    await syncUsebuyCatalog({ fetchResult, today: TODAY });
    const rows = await db
      .select({ key: x402Endpoints.resourceKey, status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.source, "celo_discovery"));
    assert.equal(rows.find((r) => r.key === LIVE)?.status, "active");
    assert.equal(rows.find((r) => r.key === GHOST)?.status, "delisted");
  });

  test("完全な catalog 同期のあと、一覧に無い x/posts/search の別 source 行は delisted になる", async () => {
    const db = getDb();
    assert.ok(db);
    await seedGhosts(db);

    const body = readFileSync(FIXTURE, "utf8");
    const fetchResult = {
      items: (await import("@/lib/observatory/usebuy-catalog")).parseUsebuyCatalogCapabilities(JSON.parse(body)),
      totalCount: 2,
      fetchedCount: 2,
      complete: true as const,
    };

    const summary = await syncUsebuyCatalog({ fetchResult, today: TODAY });
    assert.equal(summary.ghostDelisted, 2);
    assert.equal(summary.events.filter((e) => e.eventType === "delisted").length, 0);

    const ghosts = await db
      .select({ source: x402Endpoints.source, status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.resourceKey, GHOST));
    assert.equal(ghosts.length, 2);
    for (const row of ghosts) {
      assert.equal(row.status, "delisted", row.source);
    }

    const liveCelo = await db
      .select({ status: x402Endpoints.status })
      .from(x402Endpoints)
      .where(and(eq(x402Endpoints.resourceKey, LIVE), eq(x402Endpoints.source, "celo_discovery")));
    assert.equal(liveCelo.length, 1);
    assert.equal(liveCelo[0]?.status, "active", "一覧に載る YouTube の celo 行は active のまま");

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