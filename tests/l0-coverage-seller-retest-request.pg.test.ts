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

  test("台帳の写し: 決済した購入があれば払わない確認を通り ALLOW、購入なしと evm レーンの写しは測らない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`,
    );
    const add = async (host: string, source: string, bought: boolean) => {
      const resourceUrl = `https://${host}.example/v1/data`;
      const id = randomUUID();
      await db
        .insert(schema.x402Endpoints)
        .values({ id, resourceUrl, resourceKey: `${host}.example/v1/data`, method: "GET", source, network: chain, payTo, status: "active" });
      if (bought) {
        await db.insert(schema.x402L1Purchases).values({
          endpointId: id,
          status: "settled",
          payer: PAYER,
          network: chain,
          spentUnits: "5000",
          amountUnits: "5000",
          attemptedAt: new Date(),
          txHash: `0x${Buffer.from(host).toString("hex").padEnd(64, "0")}`.slice(0, 66),
          authNonce: `auth-${host}`,
          httpStatusPaid: 200,
          payloadNonEmpty: true,
          rawResponseMeta: {},
        });
      }
      return { id, resourceUrl };
    };
    const ledger = await add("ledger-bought", "vet402_delivery_ledger", true);
    const ledgerUnbought = await add("ledger-unbought", "vet402_delivery_ledger", false);
    const evmLane = await add("evm-bought", "vet402_evm_lane", true);

    const verdictOf = async () => {
      const loaded = await loadSellerFacts(ledger.id);
      assert.ok(loaded);
      return decidePayer(loaded.facts, { l0UnverifiedCause: loaded.l0UnverifiedCause ?? null, l1NotCounted: loaded.l1NotCounted });
    };
    const before = await verdictOf();
    assert.equal(before.recommendation, "WARN");
    assert.ok(before.reason_codes.includes("l0_unverified_not_probed"), before.reason_codes.join(","));

    const seen: string[] = [];
    await runL0ProbeBatch({
      tier: "coverage",
      limit: 20,
      concurrency: 3,
      skipPriority: true,
      fetchImpl: async (url: string) => {
        seen.push(url);
        const accepts = [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }];
        return new Response(JSON.stringify({ x402Version: 2, accepts }), { status: 402, headers: { "content-type": "application/json" } });
      },
    });
    assert.ok(seen.includes(ledger.resourceUrl), seen.join(","));
    assert.ok(!seen.includes(ledgerUnbought.resourceUrl), seen.join(","));
    assert.ok(!seen.includes(evmLane.resourceUrl), seen.join(","));
    const after = await verdictOf();
    assert.equal(after.recommendation, "ALLOW", after.reason_codes.join(","));
  });

  test("まだ公開していない購入（blind_until が未来）だけの依頼は測らず、公開の時刻を過ぎたら測る", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`,
    );
    const req = SELLER_RETEST_TEST_REQUESTS[0]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt: new Date(),
      txHash: `0x${"b1".repeat(32)}`,
      authNonce: "auth-blind",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      blindUntil: new Date(Date.now() + 86_400_000),
      rawResponseMeta: { selection: "seller_request", sellerRequestId: req.id },
    });
    const urls: string[] = [];
    const run = () =>
      runL0ProbeBatch({
        tier: "coverage",
        limit: 5,
        concurrency: 1,
        skipPriority: true,
        fetchImpl: async (url: string) => {
          urls.push(url);
          return new Response("{}", { status: 402 });
        },
      });
    await run();
    assert.deepEqual(urls, []);
    await db.execute(sql`UPDATE x402_l1_purchases SET blind_until = now() - interval '1 minute'`);
    await run();
    assert.deepEqual(urls, [resolveSellerRetestUrl(req.url, PAYER)]);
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

  test("evm / keeta のレーン写しは settled があっても coverage 候補に入らず HTTP を送らない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { EVM_LANE_ENDPOINT_SOURCE } = await import("@/lib/observatory/evm-lane-ingest");
    const { KEETA_LANE_ENDPOINT_SOURCE } = await import("@/lib/observatory/keeta-lane-ingest");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    const laneSources = [
      ["evm", EVM_LANE_ENDPOINT_SOURCE],
      ["keeta", KEETA_LANE_ENDPOINT_SOURCE],
    ] as const;
    for (const [label, source] of laneSources) {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
      const id = randomUUID();
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: `${label}-lane.example/p`,
        resourceUrl: `https://${label}-lane.example/p`,
        method: "GET",
        priceAmount: "1000",
        payTo,
        network: chain,
        source,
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
      assert.equal(hits, 0, label);
    }
  });

  test("依頼レーンの L0 probe を足しても export・日次 rollup・delivery listings の件数は変わらない（listings は依頼の endpoint も数える）", async () => {
    const { readL0Export } = await import("@/lib/observatory/l0-export");
    const { rollupDailyMetrics } = await import("@/lib/observatory/metrics-rollup");
    const { readDeliveryByProtocol } = await import("@/lib/observatory/delivery-by-protocol");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_daily_metrics`);

    const cdpId = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id: cdpId,
      resourceKey: "plain.example/a",
      resourceUrl: "https://plain.example/a",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: "cdp_bazaar",
      status: "active",
    });
    const req = SELLER_RETEST_TEST_REQUESTS[0]!;
    const retestId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId: retestId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "1",
      amountUnits: "1",
      attemptedAt: new Date(),
      rawResponseMeta: { sellerRequestId: req.id },
    });

    const day = new Date().toISOString().slice(0, 10);
    const exportRows = () => (readL0Export() as Promise<NonNullable<Awaited<ReturnType<typeof readL0Export>>>>).then((r) => r.rows.length);
    const rollupL0 = async () => {
      await rollupDailyMetrics(day);
      const rows = await db.select().from(schema.x402DailyMetrics);
      return rows.reduce((a, r) => a + Number(r.l0Probes ?? 0), 0);
    };
    const listingTotal = async () => {
      const body = (await readDeliveryByProtocol())!;
      return body.windows.allTime.protocols.reduce((a, p) => a + p.listings, 0);
    };

    const expBefore = await exportRows();
    const rollBefore = await rollupL0();
    const listBefore = await listingTotal();
    assert.equal(expBefore, 1, "export は cdp のみ（依頼レーンの endpoint は載せない）");
    assert.equal(listBefore, 2, "delivery listings は依頼レーンも数える");

    await db.insert(schema.x402L0Probes).values({
      endpointId: retestId,
      method: "GET",
      verdict: "pass",
      dialect: "v2",
      probedAt: new Date(),
    });

    const expAfter = await exportRows();
    await db.execute(sql`TRUNCATE x402_daily_metrics`);
    const rollAfter = await rollupL0();
    const listAfter = await listingTotal();

    assert.equal(expAfter, expBefore);
    assert.equal(rollAfter, rollBefore);
    assert.equal(listAfter, listBefore);

    // 台帳の写しの確認の行も日次に入れない（2026-12-29）。
    const ledgerId = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id: ledgerId,
      resourceKey: "ledger.example/a",
      resourceUrl: "https://ledger.example/a",
      method: "GET",
      payTo,
      network: chain,
      source: "vet402_delivery_ledger",
      status: "active",
    });
    await db.insert(schema.x402L0Probes).values({ endpointId: ledgerId, method: "GET", verdict: "pass", dialect: "v2", probedAt: new Date() });
    await db.execute(sql`TRUNCATE x402_daily_metrics`);
    assert.equal(await rollupL0(), rollBefore, "台帳の写しの probe は日次に入らない");

    await db.insert(schema.x402L0Probes).values({
      endpointId: cdpId,
      method: "GET",
      verdict: "pass",
      dialect: "v2",
      probedAt: new Date(),
    });
    await db.execute(sql`TRUNCATE x402_daily_metrics`);
    const rollCdp = await rollupL0();
    assert.equal(rollCdp, rollBefore + 1, "通常 endpoint の probe だけ日次に入る");
  });
}