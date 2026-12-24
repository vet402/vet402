// coverage: 購入済み依頼レーンの L0（実 DB・2026-12-24）。
// Run: OBSERVATORY_SELLER_RETEST_TEST_LIST=1 TEST_DATABASE_URL=postgres:///l0paid_sr \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l0-coverage-seller-retest-request.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  SELLER_RETEST_REQUEST_SOURCE,
  SELLER_RETEST_TEST_REQUESTS,
  resolveSellerRetestUrl,
} from "@/lib/observatory/seller-retest-requests";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l0 coverage seller retest (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST = "1";

  const PAYER = "0xf39fd6e51aad88f6f4ce6bb6bfcb3678f9cf0c731";
  const payTo = "0x0000000000000000000000000000000000000001";
  const chain = "eip155:8453";

  test("購入と同じ GET/POST・本文・クエリで coverage L0 が pass し check が ALLOW", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");

    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`,
    );

    const getReq = SELLER_RETEST_TEST_REQUESTS[0]!;
    const postReq = SELLER_RETEST_TEST_REQUESTS[1]!;
    const queryReq = SELLER_RETEST_TEST_REQUESTS[2]!;

    const getId = await ensureSellerRetestEndpoint(db, getReq, PAYER);
    const postId = await ensureSellerRetestEndpoint(db, postReq, PAYER);
    const queryId = await ensureSellerRetestEndpoint(db, queryReq, PAYER);

    const settle = async (endpointId: string, requestId: string) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: new Date(),
        txHash: `0x${requestId.replace(/-/g, "").padEnd(64, "0")}`.slice(0, 66),
        authNonce: `auth-${requestId}`,
        httpStatusPaid: 200,
        payloadNonEmpty: true,
        rawResponseMeta: { selection: "seller_request", sellerRequestId: requestId },
      });
    };
    await settle(getId, getReq.id);
    await settle(postId, postReq.id);
    await settle(queryId, queryReq.id);

    const observed: { url: string; method?: string; body?: string; headers: Record<string, string> }[] = [];
    const challenge = JSON.stringify({
      x402Version: 2,
      accepts: [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }],
    });
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      if (init?.headers) {
        const h = init.headers as Record<string, string>;
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      }
      observed.push({ url, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined, headers });
      return new Response(challenge, { status: 402, headers: { "content-type": "application/json" } });
    };

    const summary = await runL0ProbeBatch({
      tier: "coverage",
      limit: 20,
      concurrency: 3,
      fetchImpl,
      skipPriority: true,
    });
    assert.ok(summary.probed >= 3, JSON.stringify(summary));
    assert.equal(
      observed.some((o) => o.url === resolveSellerRetestUrl(getReq.url, PAYER) && o.method === "GET"),
      true,
    );
    const postUrl = resolveSellerRetestUrl(postReq.url, PAYER);
    const postHit = observed.find((o) => o.url === postUrl && o.method === "POST");
    assert.ok(postHit, JSON.stringify(observed));
    assert.equal(postHit.body, postReq.body);
    const queryUrl = resolveSellerRetestUrl(queryReq.url, PAYER);
    assert.ok(observed.some((o) => o.url === queryUrl), queryUrl);
    for (const o of observed) {
      assert.ok(!o.headers["payment-signature"] && !o.headers["x-payment"], JSON.stringify(o.headers));
    }

    const loaded = await loadSellerFacts(getId);
    assert.ok(loaded);
    assert.equal(loaded.facts.l0.status, "pass");
    const decision = decidePayer(loaded.facts, {
      l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
      l1NotCounted: loaded.l1NotCounted,
    });
    assert.equal(decision.recommendation, "ALLOW", decision.reason_codes.join(","));
    assert.ok(!decision.reason_codes.includes("l0_unverified_not_probed"));
  });

  test("依頼表に無い settled 依頼が 40 件あっても、測れる 1 件へ HTTP が飛び 2 回目も同じ 40 件が先頭を占有しない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { L0_COVERAGE_PAID_UNPROBED_PER_RUN } = await import("@/lib/observatory/l0-coverage7d");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`,
    );
    const goodReq = SELLER_RETEST_TEST_REQUESTS[0]!;
    const goodId = await ensureSellerRetestEndpoint(db, goodReq, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId: goodId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt: new Date("2026-10-30T00:00:00Z"),
      txHash: "0x" + "a".repeat(64),
      rawResponseMeta: { sellerRequestId: goodReq.id },
    });
    for (let i = 0; i < L0_COVERAGE_PAID_UNPROBED_PER_RUN; i++) {
      const id = randomUUID();
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: `orphan-${i}.example/p`,
        resourceUrl: `https://orphan-${i}.example/p`,
        method: "GET",
        priceAmount: "1000",
        payTo,
        network: chain,
        source: SELLER_RETEST_REQUEST_SOURCE,
        status: "active",
        firstSeenAt: new Date("2026-10-30T00:00:00Z"),
      });
      await db.insert(schema.x402L1Purchases).values({
        endpointId: id,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "1",
        amountUnits: "1",
        attemptedAt: new Date("2026-10-30T00:00:00Z"),
        rawResponseMeta: { sellerRequestId: `missing-catalog-${i}` },
      });
    }
    const goodUrl = resolveSellerRetestUrl(goodReq.url, PAYER);
    let hits = 0;
    const fetchImpl = async (url: string) => {
      if (url === goodUrl) hits++;
      return new Response("{}", { status: 500 });
    };
    const run1 = await runL0ProbeBatch({
      tier: "coverage",
      limit: 10,
      concurrency: 2,
      fetchImpl,
      skipPriority: true,
    });
    assert.equal(hits, 1, `1 回目で測れる依頼へ HTTP（summary=${JSON.stringify(run1)}）`);
    hits = 0;
    const run2 = await runL0ProbeBatch({
      tier: "coverage",
      limit: 10,
      concurrency: 2,
      fetchImpl,
      skipPriority: true,
    });
    assert.equal(hits, 0, "7 日内に L0 行が書けたので 2 回目は同じ行を先頭 40 で占有しない");
    assert.ok(run2.skippedRecent >= 1 || run2.probed === 0, JSON.stringify(run2));
  });

  test("依頼表に無い sellerRequestId の行は HTTP を送らない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "orphan.example/p",
      resourceUrl: "https://orphan.example/p",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: SELLER_RETEST_REQUEST_SOURCE,
      status: "active",
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId: id,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "1",
      amountUnits: "1",
      attemptedAt: new Date(),
      rawResponseMeta: { sellerRequestId: "missing-from-catalog" },
    });
    let hits = 0;
    const summary = await runL0ProbeBatch({
      tier: "coverage",
      limit: 5,
      fetchImpl: async () => {
        hits++;
        return new Response("{}", { status: 500 });
      },
      skipPriority: true,
    });
    assert.equal(hits, 0);
    assert.equal(summary.probed, 0, "依頼表に無い行は coverage 候補に入らない");
  });

  test("レーン写し 3 種は settled があっても coverage 候補に入らず HTTP を送らない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { EVM_LANE_ENDPOINT_SOURCE } = await import("@/lib/observatory/evm-lane-ingest");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "evm-lane.example/p",
      resourceUrl: "https://evm-lane.example/p",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: EVM_LANE_ENDPOINT_SOURCE,
      status: "active",
    });
    await db.insert(schema.x402L1Purchases).values({
      endpointId: id,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "1",
      amountUnits: "1",
      attemptedAt: new Date(),
    });
    let hits = 0;
    await runL0ProbeBatch({
      tier: "coverage",
      limit: 5,
      fetchImpl: async () => {
        hits++;
        return new Response("{}", { status: 500 });
      },
      skipPriority: true,
    });
    assert.equal(hits, 0);
  });

  test("delivery 掲載数 SQL は seller_retest_request 行を数える（rollup の L0 除外とは別）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { operatorExclusionPredicate } = await import("@/lib/observatory/operator-sql");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const countListings = async () => {
      const raw = await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_endpoints e
        WHERE ${operatorExclusionPredicate("e")}`);
      const rows = Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? []);
      return Number((rows[0] as { n: number }).n);
    };
    const base = await countListings();
    await db.insert(schema.x402Endpoints).values({
      id: randomUUID(),
      resourceKey: "plain.example/a",
      resourceUrl: "https://plain.example/a",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: "cdp_bazaar",
      status: "active",
    });
    const withCdp = await countListings();
    await db.insert(schema.x402Endpoints).values({
      id: randomUUID(),
      resourceKey: "req.example/r",
      resourceUrl: "https://req.example/r",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: SELLER_RETEST_REQUEST_SOURCE,
      status: "active",
    });
    const withRetest = await countListings();
    assert.equal(withCdp, base + 1);
    assert.equal(withRetest, withCdp + 1);
  });

  if (process.env.L0_COVERAGE_EXPLAIN_BENCH === "1") {
    test("EXPLAIN: 大きい fixture で coverage 候補 SELECT（手元ベンチのみ）", async () => {
      const { getDb } = await import("@/lib/db/client");
      const { sql } = await import("drizzle-orm");
      const { l0CoverageHostReceiptCteSql, l0CoverageHostReceiptJoinSql, l0OrderBy } = await import(
        "@/lib/observatory/coverage",
      );
      const { l0CoveragePaidPurchaseCteSql, l0CoveragePaidPurchaseJoinSql } = await import(
        "@/lib/observatory/l0-coverage7d",
      );
      const { l0CoverageProbeWhereSql } = await import("@/lib/observatory/coverage");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
      await db.execute(sql`
        INSERT INTO x402_endpoints (id, resource_key, resource_url, method, price_amount, pay_to, network, source, status)
        SELECT gen_random_uuid(), 'k' || g, 'https://bench.example/' || g, 'GET', '1000', ${payTo}, ${chain}, 'cdp_bazaar', 'active'
        FROM generate_series(1, 200000) g`);
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, network, spent_units, amount_units, attempted_at)
        SELECT id, 'settled', ${chain}, '1', '1', now() FROM x402_endpoints LIMIT 5000`);
      await db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at)
        SELECT id, 'GET', 'pass', now() - interval '1 day' FROM x402_endpoints OFFSET 1000 LIMIT 500000`);
      const raw = await db.execute(sql`
        EXPLAIN (ANALYZE, FORMAT TEXT)
        WITH ${l0CoverageHostReceiptCteSql(true)}, ${l0CoveragePaidPurchaseCteSql()}
        SELECT e.id FROM x402_endpoints e
        ${sql`${l0CoverageHostReceiptJoinSql()} ${l0CoveragePaidPurchaseJoinSql()}`}
        LEFT JOIN LATERAL (SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id) lp ON true
        WHERE ${l0CoverageProbeWhereSql()}
        ORDER BY ${l0OrderBy("coverage")}
        LIMIT 50`);
      const lines = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { "QUERY PLAN": string }[];
      const plan = lines.map((r) => r["QUERY PLAN"] ?? Object.values(r)[0]).join("\n");
      assert.match(plan, /x402_l1_purchases/);
      assert.doesNotMatch(plan, /Seq Scan on x402_endpoints e\s*\n[^\n]*Rows Removed by Filter: [0-9]{5,}/, plan);
    });
  }
}