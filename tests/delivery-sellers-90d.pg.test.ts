// GET /api/v1/delivery/sellers.json?window_days=90（DB）。
// Run: TEST_DATABASE_URL=postgres://takeshi@localhost:5432/cur_list90 npx tsx --test --test-force-exit --test-concurrency=2 tests/delivery-sellers-90d.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FEED_90_SCALE_EPS = 6_700;
const PURCHASES_PER_EP = 22;
const FEED_90_SCALE_PURCHASES = FEED_90_SCALE_EPS * PURCHASES_PER_EP;

if (TEST_DB) {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
}
process.env.PROXY_HEADER_SOURCE = "generic";

test("90d feed: boundary, delisted, alignment with 30d, blind, cache key", { skip: !TEST_DB }, async () => {
  const schema = await import("@/lib/db/schema");
  const { getDb } = await import("@/lib/db/client");
  const { sql } = await import("drizzle-orm");
  const { canonicalUrl, endpointHash, resourceId } = await import("@/lib/ids/canonical");
  const { readDeliverySellersFeed } = await import("@/lib/delivery/sellers-feed");
  const { readDeliverySellersFeed90, DELIVERY_FEED_90_PUBLIC_ROW_KEYS } = await import("@/lib/delivery/sellers-feed-90d");
  const { CATALOG_SOURCE } = await import("@/lib/observatory/catalog-source");
  const {
    getDeliveryFeedSnapshotCached,
    getDeliveryFeed90SnapshotCached,
    resetDeliveryFeedCacheForTest,
    deliveryFeedDbReadCount,
    deliveryFeed90DbReadCount,
  } = await import("@/lib/delivery/sellers-feed-cache");
  const db = getDb()!;

  await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);
  await db.execute(sql`DELETE FROM ip_rate_limits WHERE bucket_key = 'export-inflight:global'`);

  const payTo = "0x7777777777777777777777777777777777777777";
  const payer = "0x8888888888888888888888888888888888888888";
  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000);
  const daysAgo = (d: number) => new Date(now - d * 86_400_000);

  const mkEp = async (url: string, o: { status?: string; network?: string }) => {
    const c = canonicalUrl(url)!;
    const method = "GET";
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: url,
        resourceUrl: url,
        canonicalUrl: c.url,
        resourceId: resourceId(method, c.url),
        endpointHash: endpointHash(c.url),
        source: CATALOG_SOURCE,
        method,
        network: o.network ?? "eip155:8453",
        payTo,
        priceAmount: "7000",
        status: o.status ?? "active",
        payeeId: `eip155:8453:${payTo}`,
        lastSeenAt: daysAgo(0),
      })
      .returning();
    return ep.id;
  };

  let txSeq = 0;
  const mkPurchase = async (
    endpointId: string,
    o: {
      status: string;
      http?: number | null;
      payload?: boolean | null;
      at: Date;
      network?: string;
      blindUntil?: Date | null;
      settlementVerified?: boolean | null;
    },
  ) => {
    const tx = `0x${(++txSeq).toString(16).padStart(64, "0")}`;
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      attemptedAt: o.at,
      status: o.status,
      network: o.network ?? "eip155:8453",
      httpStatusPaid: o.http ?? null,
      payloadNonEmpty: o.payload ?? null,
      authNonce: "0xNONCE",
      payer,
      payTo,
      txHash: tx,
      amountUnits: "7000",
      spentUnits: "7000",
      blindUntil: o.blindUntil ?? null,
      ...(o.settlementVerified !== undefined ? { settlementVerified: o.settlementVerified } : {}),
    });
    return { tx, network: o.network ?? "eip155:8453", at: o.at };
  };

  const boundaryUrl = "https://feed-90-boundary.example/api";
  const boundaryId = await mkEp(boundaryUrl, {});
  await mkPurchase(boundaryId, { status: "settled", http: 200, payload: true, at: hoursAgo(90 * 24 + 1) });
  const insideAt = hoursAgo(89 * 24 + 23);
  await mkPurchase(boundaryId, { status: "settled", http: 200, payload: true, at: insideAt });
  await mkPurchase(boundaryId, { status: "settled", http: 200, payload: true, at: hoursAgo(40) });

  const delistedUrl = "https://feed-90-delisted.example/api";
  const delistedId = await mkEp(delistedUrl, { status: "delisted" });
  await mkPurchase(delistedId, { status: "settled", http: 200, payload: true, at: daysAgo(5) });

  const blindUrl = "https://feed-90-blind.example/api";
  const blindId = await mkEp(blindUrl, {});
  await mkPurchase(blindId, {
    status: "settled",
    http: 200,
    payload: true,
    at: daysAgo(3),
    blindUntil: new Date(now + 86_400_000),
  });

  const multiNetUrl = "https://feed-90-multinet.example/api";
  const multiId = await mkEp(multiNetUrl, {});
  await mkPurchase(multiId, { status: "settled", http: 200, payload: true, at: daysAgo(60), network: "eip155:8453" });
  await mkPurchase(multiId, { status: "settled", http: 200, payload: true, at: daysAgo(10), network: "eip155:5042" });

  const fallbackUrl = "https://feed-90-fallback.example/api";
  const fallbackId = await mkEp(fallbackUrl, {});
  const fallbackDelivered = await mkPurchase(fallbackId, { status: "settled", http: 200, payload: true, at: daysAgo(20) });
  await mkPurchase(fallbackId, { status: "settled", http: 500, payload: true, at: daysAgo(1), network: "eip155:5042" });

  const onlyOutsideUrl = "https://feed-90-outside-window.example/api";
  const onlyOutsideId = await mkEp(onlyOutsideUrl, {});
  await mkPurchase(onlyOutsideId, { status: "settled", http: 200, payload: true, at: new Date(now - (90 * 86_400_000 + 60_000)) });

  const onlyInsideEdgeUrl = "https://feed-90-inside-edge.example/api";
  const onlyInsideEdgeId = await mkEp(onlyInsideEdgeUrl, {});
  const insideEdge = await mkPurchase(onlyInsideEdgeId, {
    status: "settled",
    http: 200,
    payload: true,
    at: new Date(now - (89 * 86_400_000 + 23 * 3_600_000)),
  });

  const notDeliveredUrl = "https://feed-90-not-delivered.example/api";
  const notDeliveredId = await mkEp(notDeliveredUrl, {});
  await mkPurchase(notDeliveredId, {
    status: "settled",
    http: 200,
    payload: false,
    settlementVerified: false,
    at: daysAgo(5),
  });

  const tieTimeUrl = "https://feed-90-tie-time.example/api";
  const tieTimeId = await mkEp(tieTimeUrl, {});
  const tieAt = daysAgo(30);
  const tieA = await mkPurchase(tieTimeId, { status: "settled", http: 200, payload: true, at: tieAt });
  const tieB = await mkPurchase(tieTimeId, { status: "settled", http: 200, payload: true, at: tieAt });

  const hiddenStatusUrl = "https://feed-90-hidden-status.example/api";
  const hiddenStatusId = await mkEp(hiddenStatusUrl, { status: "withdrawn" });
  await mkPurchase(hiddenStatusId, { status: "settled", http: 200, payload: true, at: daysAgo(4) });

  const distinctOnUrl = "https://feed-90-distinct-on.example/api";
  const distinctOnId = await mkEp(distinctOnUrl, {});
  const oldDelivered = await mkPurchase(distinctOnId, { status: "settled", http: 200, payload: true, at: daysAgo(89) });
  for (let i = 0; i < 201; i++) {
    await mkPurchase(distinctOnId, { status: "settled", http: 500, payload: false, at: new Date(now - i * 3_600_000) });
  }

  const { toIsoUtc } = await import("@/lib/util/iso-utc");
  const body90 = await readDeliverySellersFeed90(db, { windowDays: 90, network: null, minDelivered: null, listedIn: null, cursor: null });
  assert.equal(body90.window_days, 90);
  assert.ok(!("rate_formula" in body90));

  const boundary = body90.rows.find((r) => r.url === boundaryUrl);
  assert.ok(boundary, "inside 89d23h row");
  assert.equal(boundary!.last_delivered_at, toIsoUtc(hoursAgo(40).toISOString()), "newest delivered in window");

  const delisted = body90.rows.find((r) => r.url === delistedUrl);
  assert.ok(delisted, "delisted with delivery");
  assert.equal(delisted!.listed, false);
  // 掲載の状態と購入の状態は同じ列名 status。取り違えると、掲載中の URL まで false になる。
  assert.deepEqual(
    body90.rows.filter((r) => !r.listed).map((r) => r.url),
    [delistedUrl],
    "only the delisted listing says listed: false",
  );

  assert.ok(!body90.rows.some((r) => r.url === blindUrl), "blind purchase hidden");

  assert.equal(body90.rows.filter((r) => r.url === multiNetUrl).length, 2, "two paid chains");

  const fallback = body90.rows.find((r) => r.url === fallbackUrl && r.network === "eip155:8453");
  assert.ok(fallback);
  assert.equal(fallback!.last_delivered_at, toIsoUtc(fallbackDelivered.at.toISOString()));
  assert.equal(fallback!.last_delivered_tx, fallbackDelivered.tx);
  assert.equal(fallback!.last_delivered_pay_to, payTo);
  assert.equal(fallback!.last_delivered_network, fallbackDelivered.network);
  assert.ok(!body90.rows.some((r) => r.url === fallbackUrl && r.network === "eip155:5042"), "http 500 chain omitted");

  assert.ok(!body90.rows.some((r) => r.url === onlyOutsideUrl), "purchase before 90d window omitted");
  const insideEdgeRow = body90.rows.find((r) => r.url === onlyInsideEdgeUrl);
  assert.ok(insideEdgeRow);
  assert.equal(insideEdgeRow!.last_delivered_tx, insideEdge.tx);

  assert.ok(!body90.rows.some((r) => r.url === notDeliveredUrl), "unsettled empty payload omitted");

  const tieRow = body90.rows.find((r) => r.url === tieTimeUrl);
  assert.ok(tieRow);
  assert.ok(
    (tieRow!.last_delivered_tx === tieA.tx && tieRow!.last_delivered_pay_to === payTo) ||
      (tieRow!.last_delivered_tx === tieB.tx && tieRow!.last_delivered_pay_to === payTo),
    "four fields from one purchase",
  );

  assert.ok(!body90.rows.some((r) => r.url === hiddenStatusUrl), "withdrawn listing hidden like 30d feed");

  const distinctRow = body90.rows.find((r) => r.url === distinctOnUrl);
  assert.ok(distinctRow);
  assert.equal(distinctRow!.last_delivered_tx, oldDelivered.tx, "201 newer failures do not drop older delivery");

  assert.equal(body90.rows.length, 8, "fixture row count before scale seed");
  assert.ok(body90.rows.every((r) => r.last_delivered_at !== null), "only delivered rows");
  for (const row of body90.rows) {
    assert.deepEqual(Object.keys(row).sort(), [...DELIVERY_FEED_90_PUBLIC_ROW_KEYS].sort());
    assert.ok(row.last_delivered_network && row.last_delivered_pay_to && row.last_delivered_tx);
  }

  const body30 = await readDeliverySellersFeed(db, { windowDays: 30, network: null, minDelivered: null, listedIn: null, cursor: null });
  for (const r30 of body30.rows) {
    if (r30.last_delivered_at_30d === null) continue;
    const r90 = body90.rows.find((r) => r.url === r30.url && r.method === r30.method && r.network === r30.network);
    assert.ok(r90, `90d row for delivered 30d row ${r30.url}`);
    assert.equal(r90.last_delivered_at, r30.last_delivered_at_30d, r30.url);
    assert.equal(r90.last_delivered_network, r30.last_delivered_network_30d, r30.url);
    assert.equal(r90.last_delivered_pay_to, r30.last_delivered_pay_to_30d, r30.url);
    assert.equal(r90.last_delivered_tx, r30.last_delivered_tx_30d, r30.url);
  }

  resetDeliveryFeedCacheForTest();
  await getDeliveryFeedSnapshotCached(db);
  await getDeliveryFeed90SnapshotCached(db);
  assert.equal(deliveryFeedDbReadCount(), 1);
  assert.equal(deliveryFeed90DbReadCount(), 1);
  resetDeliveryFeedCacheForTest();
  await getDeliveryFeed90SnapshotCached(db);
  await getDeliveryFeed90SnapshotCached(db);
  assert.equal(deliveryFeed90DbReadCount(), 1, "90d process cache reuses snapshot");

  await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);
  await db.execute(sql`DELETE FROM ip_rate_limits WHERE bucket_key = 'export-inflight:global'`);
  await db.execute(sql`
    INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, last_seen_at)
    SELECT 'host' || n, 'https://scale90-' || n || '.example/p', ${CATALOG_SOURCE}, 'GET', 'eip155:8453', ${payTo}, '1000', 'active',
           'https://scale90-' || n || '.example/p', now()
    FROM generate_series(1, ${FEED_90_SCALE_EPS}) n`);
  await db.execute(sql`
    WITH ids AS (SELECT id, row_number() OVER (ORDER BY id) rn FROM x402_endpoints LIMIT ${FEED_90_SCALE_EPS})
    INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, network, http_status_paid, payload_non_empty, spent_units, amount_units, payer, pay_to, tx_hash)
    SELECT ids.id,
           now() - ((p.i % 85) + 1) * interval '1 day',
           'settled', 'eip155:8453', 200, true, '1000', '1000', ${payer}, ${payTo},
           ('0x' || lpad(to_hex((ids.rn - 1) * ${PURCHASES_PER_EP} + p.i), 64, '0'))::text
    FROM ids CROSS JOIN generate_series(1, ${PURCHASES_PER_EP}) p(i)`);
  await db.execute(sql`VACUUM ANALYZE x402_endpoints`);
  await db.execute(sql`VACUUM ANALYZE x402_l1_purchases`);

  const { latestDelivered90Sql } = await import("@/lib/delivery/sellers-feed-90d");
  const explain = await db.execute(sql`
    EXPLAIN (FORMAT TEXT)
    SELECT 1 FROM (${latestDelivered90Sql()}) AS feed90 LIMIT 1`);
  const explainText = JSON.stringify(explain);
  console.log("scale90_explain_snip", explainText.slice(0, 400));
  assert.ok(/Unique|Distinct/i.test(explainText), "EXPLAIN should show DISTINCT ON plan");

  const { readDeliverySellersFeed90Snapshot } = await import("@/lib/delivery/sellers-feed-90d");
  const t0 = performance.now();
  const snap = await readDeliverySellersFeed90Snapshot(db);
  const snapshotMs = performance.now() - t0;
  console.log("scale90_snapshot_ms", snapshotMs, "rows", snap.rows.length, "purchases", FEED_90_SCALE_PURCHASES);
  assert.ok(snapshotMs < 1_000, `90d snapshot ${snapshotMs}ms`);

  let cursor: string | null = null;
  const seen = new Set<string>();
  let total = 0;
  for (;;) {
    const page = await readDeliverySellersFeed90(db, { windowDays: 90, network: null, minDelivered: null, listedIn: null, cursor });
    if (total === 0) total = page.total_rows;
    for (const r of page.rows) {
      const k = `${r.url}\0${r.method}\0${r.network}`;
      assert.ok(!seen.has(k));
      seen.add(k);
    }
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  assert.equal(seen.size, total);
});