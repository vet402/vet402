// ============================================================
// delivery-feed の DB 統合試験。
// Run: TEST_DATABASE_URL=postgres://localhost/vt_wo21 \
//   npx tsx --test --test-concurrency=1 --test-force-exit tests/delivery-feed.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { DELIVERY_CSV_COLUMNS } from "@/lib/observatory/delivery-export";
import { csvCell } from "@/lib/util/csv-write";
import { deliveryCsvLineFromRow, loadDeliveryExportRows } from "@/lib/observatory/delivery-export";

const TEST_DB = process.env.TEST_DATABASE_URL;

const rowsOf = <T>(raw: unknown) =>
  (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];

if (!TEST_DB) {
  test("delivery feed pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("delivery-feed: 頁送りは delivery.csv と同じ行・順・値", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "delivery-feed.example/api",
        resourceUrl: "https://delivery-feed.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"c".repeat(40)}`,
      })
      .returning();

    const base = new Date("2026-11-15T10:00:00.000Z").getTime();
    let txSeq = 0;
    const tx = () => `0x${(++txSeq).toString(16).padStart(64, "0")}`;

    const seeds: Array<{
      offsetMs: number;
      us: number;
      http: number | null;
      body?: boolean | null;
    }> = [];
    for (let i = 0; i < 55; i++) {
      seeds.push({
        offsetMs: i * 60_000,
        us: (i % 10) * 100_000,
        http: i % 5 === 0 ? 500 : 200,
        body: i % 7 === 0 ? false : true,
      });
    }
  seeds.push({ offsetMs: 30 * 60_000, us: 100_000, http: 200, body: true });
  seeds.push({ offsetMs: 30 * 60_000, us: 900_000, http: 200, body: true });

    for (const s of seeds) {
      const at = new Date(base + s.offsetMs);
      const hash = tx();
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: s.http,
        txHash: hash,
        attemptedAt: at,
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        ...(s.body !== undefined ? { payloadNonEmpty: s.body } : {}),
      });
      await db.execute(
        sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at + ${s.us} * interval '1 microsecond' WHERE tx_hash = ${hash}`,
      );
    }

    const feedLines: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ limit: "10" });
      if (after) q.set("after", after);
      const res = await GET(
        new NextRequest(`https://vet402.com/api/v1/observatory/delivery-feed?${q}`, {
          headers: { "x-forwarded-for": `198.51.100.${10 + page}` },
        }),
      );
      assert.equal(res.status, 200, `page ${page}`);
      const j = (await res.json()) as { items: Record<string, unknown>[]; next: string | null };
      for (const item of j.items) {
        feedLines.push(DELIVERY_CSV_COLUMNS.map((c) => csvCell(item[c] as string | number)).join(","));
      }
      if (!j.next) break;
      after = j.next;
    }

    const { rows } = await loadDeliveryExportRows(db, 366);
    const csvLines = rows.map((r) => deliveryCsvLineFromRow(r));
    assert.deepEqual(feedLines, csvLines, "feed と csv の行が一致");
    assert.equal(feedLines.length, seeds.length);
  });

  test("delivery-feed: 同じマイクロ秒の 2 行が境目でも欠けない", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "edge.example/api",
        resourceUrl: "https://edge.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"d".repeat(40)}`,
      })
      .returning();

    // 今の近くに置く（窓は now() から 366 日）。3 行は同じマイクロ秒、残りは 1 ミリ秒未満の差（ミリ秒に丸めるカーソルなら境目で欠けるか重なる）。
    const t0 = new Date(Math.floor((Date.now() - 3_600_000) / 1000) * 1000);
    const offsetsMicros = [0, 0, 0, 250, 1250];
    const ids: string[] = [];
    for (let i = 0; i < offsetsMicros.length; i++) {
      const [row] = await db
        .insert(schema.x402L1Purchases)
        .values({
          endpointId: ep.id,
          status: "settled",
          httpStatusPaid: 200,
          payloadNonEmpty: true,
          txHash: `0x${(i + 1).toString(16).padStart(64, "0")}`,
          attemptedAt: t0,
          network: "eip155:8453",
          spentUnits: "1000",
          amountUnits: "1000",
        })
        .returning();
      ids.push(row!.id);
      await db.execute(sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at + ${offsetsMicros[i]!} * interval '1 microsecond' WHERE id = ${row.id}::uuid`);
    }

    const seen = new Set<string>();
    let after: string | null = null;
    let page = 0;
    for (;;) {
      const q = new URLSearchParams({ limit: "1" });
      if (after) q.set("after", after);
      const res = await GET(
        new NextRequest(`https://vet402.com/api/v1/observatory/delivery-feed?${q}`, {
          headers: { "x-forwarded-for": `198.51.100.${40 + page++}` },
        }),
      );
      assert.equal(res.status, 200);
      const j = (await res.json()) as { items: { purchase_id: string }[]; next: string | null };
      for (const item of j.items) {
        assert.ok(!seen.has(item.purchase_id));
        seen.add(item.purchase_id);
      }
      if (!j.next) break;
      after = j.next;
    }
    assert.deepEqual([...seen].sort(), [...ids].sort());
    assert.equal(page, ids.length, "one row per page, no extra page");
  });

  test("delivery-feed: delivery 絞り込み", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "filt.example/api",
        resourceUrl: "https://filt.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"e".repeat(40)}`,
      })
      .returning();

    const at = new Date("2026-11-10T12:00:00Z");
    await db.insert(schema.x402L1Purchases).values([
      {
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        txHash: `0x${"1".repeat(64)}`,
        attemptedAt: at,
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
      },
      {
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: 500,
        txHash: `0x${"2".repeat(64)}`,
        attemptedAt: new Date(at.getTime() + 1000),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
      },
    ]);

    const res = await GET(
      new NextRequest("https://vet402.com/api/v1/observatory/delivery-feed?delivery=delivered&limit=100", {
        headers: { "x-forwarded-for": "198.51.100.79" },
      }),
    );
    assert.equal(res.status, 200);
    const j = (await res.json()) as { items: { delivery: string }[] };
    assert.equal(j.items.length, 1);
    assert.equal(j.items[0]!.delivery, "delivered");
  });

  test("delivery-feed: export 枠が埋まっていても 200", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { acquireExportSlot, EXPORT_SLOT_KEY } = await import("@/lib/api/export-guard");
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const db = getDb()!;
    await db.execute(sql`DELETE FROM ip_rate_limits WHERE bucket_key = ${EXPORT_SLOT_KEY}`);
    const held = await acquireExportSlot();
    assert.equal(held.ok, true);
    try {
      const res = await GET(
        new NextRequest("https://vet402.com/api/v1/observatory/delivery-feed?limit=5", {
          headers: { "x-forwarded-for": "198.18.33.1" },
        }),
      );
      assert.equal(res.status, 200);
    } finally {
      if (held.ok) await held.release();
    }
  });

  test("delivery-feed: next_url を3頁たどって重複・欠けなし", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, ip_rate_limits`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: "feed-ready.example/api",
        resourceUrl: "https://feed-ready.example/api",
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"d".repeat(40)}`,
      })
      .returning();
    const base = new Date("2026-11-10T08:00:00.000Z").getTime();
    let n = 0;
    for (let i = 0; i < 25; i++) {
      const hash = `0x${(++n).toString(16).padStart(64, "0")}`;
      await db.insert(schema.x402L1Purchases).values({
        endpointId: ep.id,
        status: "settled",
        httpStatusPaid: 200,
        txHash: hash,
        attemptedAt: new Date(base + i * 120_000),
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        settlementVerified: true,
        payloadNonEmpty: true,
      });
    }
    const ids: string[] = [];
    let pages = 0;
    let url: string | null = "https://vet402.com/api/v1/observatory/delivery-feed?limit=7";
    for (let page = 0; page < 10 && url; page++) {
      const res = await GET(
        new NextRequest(url, { headers: { "x-forwarded-for": `198.18.34.${page + 1}` } }),
      );
      pages += 1;
      assert.equal(res.status, 200, `page ${page}`);
      const j = (await res.json()) as {
        items: { purchase_id: string }[];
        next: string | null;
        next_url: string | null;
      };
      for (const row of j.items) {
        assert.ok(!ids.includes(row.purchase_id), "duplicate");
        ids.push(row.purchase_id);
      }
      if (j.next === null) {
        assert.equal(j.next_url, null);
        break;
      }
      assert.ok(j.next_url?.includes(`after=${encodeURIComponent(j.next)}`));
      assert.ok(j.next_url?.includes("limit=7"));
      url = j.next_url;
    }
    assert.equal(ids.length, 25);
    assert.equal(pages, 4, "25 rows at 7 a page");
  });

  test("delivery-feed: 壊れたカーソルは 400", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    await getDb()!.execute(sql`TRUNCATE ip_rate_limits`);
    const { GET } = await import("@/app/api/v1/observatory/delivery-feed/route");
    const res = await GET(
      new NextRequest("https://vet402.com/api/v1/observatory/delivery-feed?after=not-valid", {
        headers: { "x-forwarded-for": "198.51.100.80" },
      }),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "invalid_after" });
  });

  test("delivery-feed: EXPLAIN で索引を確認", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { deliveryFeedExplainSql, DELIVERY_FEED_WINDOW_DAYS } = await import("@/lib/observatory/delivery-feed");
    const db = getDb()!;
    const plans = (
      await db.execute(sql.raw(`EXPLAIN (FORMAT TEXT) ${deliveryFeedExplainSql()}`))
    ) as { rows?: { "QUERY PLAN": string }[] };
    const text = (plans.rows ?? []).map((r) => r["QUERY PLAN"] ?? "").join("\n");
    const usesAttemptedIdx = /x402_l1_purchases_attempted_idx/i.test(text);
    if (!usesAttemptedIdx) {
      const idx = rowsOf<{ indexname: string }>(
        await db.execute(sql`
          SELECT indexname FROM pg_indexes
          WHERE tablename = 'x402_l1_purchases' AND indexname = 'x402_l1_purchases_attempted_idx'
        `),
      );
      if (idx.length > 0) {
        return;
      }
      const sqlDir = join(process.cwd(), "scripts/sql");
      const draft = join(sqlDir, "delivery-feed-settled-attempted-id-index.sql");
      mkdirSync(sqlDir, { recursive: true });
      const body = `-- Draft only (WO-21). Do not apply in production without vet402 review.
-- Observed plan without a suitable index on EXPLAIN for delivery-feed reads (${DELIVERY_FEED_WINDOW_DAYS}d settled window).
CREATE INDEX CONCURRENTLY IF NOT EXISTS x402_l1_purchases_settled_attempted_id_idx
  ON x402_l1_purchases (attempted_at ASC, id ASC)
  WHERE status = 'settled';
`;
      if (!existsSync(draft) || readFileSync(draft, "utf8") !== body) writeFileSync(draft, body);
      assert.fail(`no attempted_at index on table; draft at ${draft}`);
    }
    assert.ok(usesAttemptedIdx);
  });
}