// 売り手申し込み購入直後の L0（実 DB・外への通信なし）。
// createdb -T vouch_test cur_probereq
// TEST_DATABASE_URL=postgres://localhost/cur_probereq npx tsx --test --test-force-exit --test-concurrency=1 tests/seller-request-probe.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("seller request probe (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST = "1";

  const PAYER = "0xf39fd6e51aad88f6f4ce6bb6bfcb3678f9cf0c731";
  const payTo = "0x0000000000000000000000000000000000000001";
  const chain = "eip155:8453";

  test("l1-purchase route: probe は runL1Batch の後・lease の try 内。catch では呼ばない", () => {
    const route = readFileSync(join(process.cwd(), "src/app/api/cron/l1-purchase/route.ts"), "utf8");
    const batch = route.indexOf("runL1Batch(");
    const probe = route.indexOf("probeRecentSellerRequests(");
    const catchAt = route.indexOf("} catch (error)");
    assert.ok(batch > 0 && probe > batch, "probe は batch の後");
    assert.ok(catchAt > probe, "catch は probe の後");
    const catchBlock = route.slice(catchAt, catchAt + 400);
    assert.doesNotMatch(catchBlock, /probeRecentSellerRequests/);
  });

  test("届いた申し込みは1回測られ、次の回では測られない", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS, resolveSellerRetestUrl } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`,
    );
    const req = SELLER_RETEST_TEST_REQUESTS[0]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    const attemptedAt = new Date();
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt,
      txHash: "0x" + "c1".repeat(32),
      authNonce: "auth-sr1",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      rawResponseMeta: { selection: "seller_request", sellerRequestId: req.id },
    });
    const urls: string[] = [];
    const challenge = JSON.stringify({
      x402Version: 2,
      accepts: [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }],
    });
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return new Response(challenge, { status: 402, headers: { "content-type": "application/json" } });
    };
    const s1 = await probeRecentSellerRequests({ fetchImpl });
    assert.equal(s1.skipped, null);
    assert.equal(s1.probed, 1);
    assert.deepEqual(urls, [resolveSellerRetestUrl(req.url, PAYER)]);
    urls.length = 0;
    const s2 = await probeRecentSellerRequests({ fetchImpl });
    assert.equal(s2.probed, 0);
    assert.deepEqual(urls, []);
  });

  test("申し込みでない購入は測らない", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "plain.example/p",
      resourceUrl: "https://plain.example/p",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      source: "cdp_bazaar",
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
      rawResponseMeta: {},
    });
    let hits = 0;
    const s = await probeRecentSellerRequests({
      fetchImpl: async () => {
        hits++;
        return new Response("{}", { status: 402 });
      },
    });
    assert.equal(s.probed, 0);
    assert.equal(hits, 0);
  });

  test("購入の attempted_at より後の L0 行があれば測らない", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[1]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    const attemptedAt = new Date(Date.now() - 2 * 3_600_000);
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt,
      txHash: "0x" + "d2".repeat(32),
      rawResponseMeta: { sellerRequestId: req.id },
    });
    await db.insert(schema.x402L0Probes).values({
      endpointId,
      method: "GET",
      verdict: "pass",
      probedAt: new Date(Date.now() - 3_600_000),
    });
    let hits = 0;
    const s = await probeRecentSellerRequests({ fetchImpl: async () => { hits++; return new Response("{}", { status: 402 }); } });
    assert.equal(s.probed, 0);
    assert.equal(hits, 0);
  });

  test("盲検（blind_until が未来）は測らない", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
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
      txHash: "0x" + "b1".repeat(32),
      blindUntil: new Date(Date.now() + 86_400_000),
      rawResponseMeta: { sellerRequestId: req.id },
    });
    let hits = 0;
    const s = await probeRecentSellerRequests({ fetchImpl: async () => { hits++; return new Response("{}", { status: 402 }); } });
    assert.equal(s.probed, 0);
    assert.equal(hits, 0);
  });

  test("25時間前の購入は測らない", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[2]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      txHash: "0x" + "e3".repeat(32),
      rawResponseMeta: { sellerRequestId: req.id },
    });
    let hits = 0;
    const s = await probeRecentSellerRequests({ fetchImpl: async () => { hits++; return new Response("{}", { status: 402 }); } });
    assert.equal(s.probed, 0);
    assert.equal(hits, 0);
  });

  test("11件目は次の回（1回10件まで）", async () => {
    const { probeRecentSellerRequests, SELLER_REQUEST_PROBE_MAX_PER_RUN } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const reqs = SELLER_RETEST_TEST_REQUESTS.slice(0, SELLER_REQUEST_PROBE_MAX_PER_RUN + 1);
    const base = Date.now() - 60_000;
    for (let i = 0; i < reqs.length; i++) {
      const req = reqs[i]!;
      const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: new Date(base + i * 1000),
        txHash: `0x${String(i).padStart(64, "0")}`,
        rawResponseMeta: { sellerRequestId: req.id },
      });
    }
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          x402Version: 2,
          accepts: [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
    const s1 = await probeRecentSellerRequests({ fetchImpl });
    assert.equal(s1.probed, SELLER_REQUEST_PROBE_MAX_PER_RUN);
    const s2 = await probeRecentSellerRequests({ fetchImpl });
    assert.equal(s2.probed, 1);
  });

  test("1件が投げても残りは測る", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const r0 = SELLER_RETEST_TEST_REQUESTS[0]!;
    const r1 = SELLER_RETEST_TEST_REQUESTS[1]!;
    const id0 = await ensureSellerRetestEndpoint(db, r0, PAYER);
    const id1 = await ensureSellerRetestEndpoint(db, r1, PAYER);
    const t = new Date();
    for (const [req, endpointId] of [[r0, id0], [r1, id1]] as const) {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: t,
        txHash: `0x${req.id.replace(/-/g, "").slice(0, 64).padEnd(64, "0")}`,
        rawResponseMeta: { sellerRequestId: req.id },
      });
    }
    const okResponse = () =>
      new Response(
        JSON.stringify({
          x402Version: 2,
          accepts: [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
    let calls = 0;
    const s = await probeRecentSellerRequests({
      probe: async (target) => {
        calls++;
        if (calls === 1) throw new Error("probe boom");
        return (await import("@/lib/observatory/l0-probe")).probeEndpoint(target, {
          fetchImpl: async () => okResponse(),
        });
      },
    });
    assert.equal(s.probed + s.failed, 2);
    assert.equal(s.probed, 1);
    assert.equal(s.failed, 1);
  });

  test("ルート開始から240秒を過ぎていたら0件", async () => {
    const { probeRecentSellerRequests, L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS } = await import("@/lib/observatory/seller-request-probe");
    const started = Date.now() - L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS - 1_000;
    let hits = 0;
    const s = await probeRecentSellerRequests({
      routeStartedAtMs: started,
      fetchImpl: async () => {
        hits++;
        return new Response("{}", { status: 402 });
      },
    });
    assert.equal(s.probed, 0);
    assert.equal(s.reason, "route_probe_cutoff");
    assert.equal(hits, 0);
  });

  test("loadTarget が開始打ち切りをまたいだら HTTP を始めない", async () => {
    const { probeRecentSellerRequests, L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[0]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId, status: "settled", payer: PAYER, network: chain, spentUnits: "5000", amountUnits: "5000",
      attemptedAt: new Date(Date.now() - 60_000), rawResponseMeta: { sellerRequestId: req.id },
    });
    const started = Date.now();
    let now = started;
    let hits = 0;
    const s = await probeRecentSellerRequests({
      routeStartedAtMs: started,
      nowMs: () => now,
      loadProbeTarget: async () => {
        now = started + L1_PURCHASE_SELLER_PROBE_START_CUTOFF_MS + 1_000;
        return { endpointId, resourceUrl: "https://example.test/r", method: "GET" } as never;
      },
      resolveProbeTarget: (_row, base) => base,
      probe: async () => {
        hits++;
        return { verdict: "pass", latencyMs: 1, rawResponseMeta: {} } as never;
      },
    });
    assert.equal(hits, 0);
    assert.equal(s.probed, 0);
  });

  test("測った後 l0_unverified_not_probed が判定から消える", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    const { decidePayer } = await import("@/lib/decision/rules");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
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
      txHash: "0x" + "f4".repeat(32),
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      rawResponseMeta: { sellerRequestId: req.id },
    });
    const verdict = async () => {
      const loaded = await loadSellerFacts(endpointId);
      assert.ok(loaded);
      return decidePayer(loaded.facts, {
        l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
        l1NotCounted: loaded.l1NotCounted,
      });
    };
    const before = await verdict();
    assert.ok(before.reason_codes.includes("l0_unverified_not_probed"), before.reason_codes.join(","));
    await probeRecentSellerRequests({
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            x402Version: 2,
            accepts: [{ amount: "5000", asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", network: chain, payTo }],
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
    });
    const after = await verdict();
    assert.ok(!after.reason_codes.includes("l0_unverified_not_probed"), after.reason_codes.join(","));
  });

  test("変異: 盲検フィルタを外すと盲検行が選ばれる", async () => {
    const { selectSellerRequestProbeCandidates } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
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
      blindUntil: new Date(Date.now() + 86_400_000),
      rawResponseMeta: { sellerRequestId: req.id },
    });
    const { publicPurchaseVisible } = await import("@/lib/observatory/blind");
    const blindOff = rowsOfBlind(
      await db.execute(sql`
        SELECT pu.id::text AS id
        FROM x402_l1_purchases pu
        WHERE pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
          AND pu.attempted_at > now() - interval '24 hours'
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      `),
    );
    assert.equal(blindOff.length, 0, "本番の SELECT は盲検を選ばない");
    const blindBroken = rowsOfBlind(
      await db.execute(sql`
        SELECT pu.id::text
        FROM x402_l1_purchases pu
        WHERE pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
          AND pu.attempted_at > now() - interval '24 hours'
      `),
    );
    assert.equal(blindBroken.length, 1, "盲検条件を外すと行が見える");
    const picked = await selectSellerRequestProbeCandidates(db);
    assert.equal(picked.length, 0);
  });

  test("変異: 24時間窓を外すと古い行が選ばれる", async () => {
    const { selectSellerRequestProbeCandidates } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[1]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      rawResponseMeta: { sellerRequestId: req.id },
    });
    assert.equal((await selectSellerRequestProbeCandidates(db)).length, 0);
    const oldBroken = rowCount(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_l1_purchases pu
        WHERE pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
          AND pu.attempted_at > now() - interval '48 hours'
      `),
    );
    assert.equal(oldBroken, 1);
  });

  test("変異: 購入後の L0 行チェックを外すと再測の対象になる", async () => {
    const { selectSellerRequestProbeCandidates } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[2]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    const attemptedAt = new Date(Date.now() - 2 * 3_600_000);
    await db.insert(schema.x402L1Purchases).values({
      endpointId,
      status: "settled",
      payer: PAYER,
      network: chain,
      spentUnits: "5000",
      amountUnits: "5000",
      attemptedAt,
      rawResponseMeta: { sellerRequestId: req.id },
    });
    await db.insert(schema.x402L0Probes).values({
      endpointId,
      method: "GET",
      verdict: "pass",
      probedAt: new Date(Date.now() - 3_600_000),
    });
    assert.equal((await selectSellerRequestProbeCandidates(db)).length, 0);
    const c = rowCount(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM x402_l1_purchases pu
        WHERE pu.endpoint_id = ${endpointId}::uuid
          AND pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
      `),
    );
    assert.equal(c, 1);
  });

  test("DB の書き込みが返らなくても、返す締め切りで数だけ返す", async () => {
    const { probeRecentSellerRequests } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const req = SELLER_RETEST_TEST_REQUESTS[0]!;
    const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
    await db.insert(schema.x402L1Purchases).values({
      endpointId, status: "settled", payer: PAYER, network: chain, spentUnits: "5000", amountUnits: "5000",
      attemptedAt: new Date(Date.now() - 60_000), rawResponseMeta: { sellerRequestId: req.id },
    });
    const started = Date.now();
    let wrote = 0;
    const out = await probeRecentSellerRequests({
      routeStartedAtMs: started,
      routeReturnDeadlineMs: started + 1_500,
      laneHoldMs: 100,
      probe: async () => ({ verdict: "pass" }) as never,
      writeProbe: () => { wrote++; return new Promise(() => {}); },
    });
    assert.equal(wrote, 1, "書き込みまで進んでいる");
    assert.deepEqual(out, { skipped: null, probed: 0, failed: 0, reason: "route_return_deadline" });
    assert.ok(Date.now() - started < 4_000);
  });

  test("同じ出品に未測定の購入が2件あっても11件以上待つときも、新しい購入から漏れなく選ぶ", async () => {
    const { selectSellerRequestProbeCandidates, SELLER_REQUEST_PROBE_MAX_PER_RUN } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const dualReq = SELLER_RETEST_TEST_REQUESTS[0]!;
    const dualEndpointId = await ensureSellerRetestEndpoint(db, dualReq, PAYER);
    const dualOlder = new Date(Date.now() - 3 * 3_600_000);
    const dualNewer = new Date(Date.now() - 30 * 60_000);
    const [olderRow] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: dualEndpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: dualOlder,
        txHash: "0x" + "a1".repeat(32),
        rawResponseMeta: { sellerRequestId: dualReq.id },
      })
      .returning();
    const [newerRow] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId: dualEndpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: dualNewer,
        txHash: "0x" + "a2".repeat(32),
        rawResponseMeta: { sellerRequestId: dualReq.id },
      })
      .returning();
    const otherReqs = SELLER_RETEST_TEST_REQUESTS.slice(1, SELLER_REQUEST_PROBE_MAX_PER_RUN + 1);
    const otherIds: string[] = [];
    const base = Date.now() - 2 * 3_600_000;
    for (let i = 0; i < otherReqs.length; i++) {
      const req = otherReqs[i]!;
      const endpointId = await ensureSellerRetestEndpoint(db, req, PAYER);
      otherIds.push(endpointId);
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settled",
        payer: PAYER,
        network: chain,
        spentUnits: "5000",
        amountUnits: "5000",
        attemptedAt: new Date(base + i * 60_000),
        txHash: `0x${String(i + 10).padStart(64, "0")}`,
        rawResponseMeta: { sellerRequestId: req.id },
      });
    }
    const dualPick = await selectSellerRequestProbeCandidates(db, 1);
    assert.equal(dualPick.length, 1);
    assert.equal(dualPick[0]!.endpointId, dualEndpointId);
    assert.equal(dualPick[0]!.purchaseId, String(newerRow!.id));
    assert.notEqual(dualPick[0]!.purchaseId, String(olderRow!.id));
    const batch1 = await selectSellerRequestProbeCandidates(db);
    assert.equal(batch1.length, SELLER_REQUEST_PROBE_MAX_PER_RUN);
    assert.equal(batch1[0]!.endpointId, dualEndpointId);
    const seen = new Set(batch1.map((r) => r.endpointId));
    assert.equal(seen.size, SELLER_REQUEST_PROBE_MAX_PER_RUN);
    assert.ok(seen.has(dualEndpointId));
    assert.ok(!seen.has(otherIds[0]!));
    for (const row of batch1) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: row.endpointId,
        method: "GET",
        verdict: "pass",
        probedAt: new Date(),
      });
    }
    const batch2 = await selectSellerRequestProbeCandidates(db);
    assert.equal(batch2.length, 1);
    assert.equal(batch2[0]!.endpointId, otherIds[0]);
  });

  test("失敗が続く古い10件があっても、いちばん新しい購入は次の回に測られる。停止中と自動禁止の掲載は候補に入らない", async () => {
    const { selectSellerRequestProbeCandidates, SELLER_REQUEST_PROBE_MAX_PER_RUN } = await import("@/lib/observatory/seller-request-probe");
    const { ensureSellerRetestEndpoint } = await import("@/lib/observatory/seller-retest");
    const { SELLER_RETEST_TEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);
    const reqs = SELLER_RETEST_TEST_REQUESTS.slice(0, SELLER_REQUEST_PROBE_MAX_PER_RUN + 1);
    const ids: string[] = [];
    for (let i = 0; i < reqs.length; i++) {
      const endpointId = await ensureSellerRetestEndpoint(db, reqs[i]!, PAYER);
      ids.push(endpointId);
      await db.insert(schema.x402L1Purchases).values({
        endpointId, status: "settled", payer: PAYER, network: chain, spentUnits: "5000", amountUnits: "5000",
        attemptedAt: new Date(Date.now() - (reqs.length - i) * 60_000), txHash: `0x${String(i).padStart(64, "0")}`,
        rawResponseMeta: { sellerRequestId: reqs[i]!.id },
      });
    }
    const first = await selectSellerRequestProbeCandidates(db);
    assert.equal(first.length, SELLER_REQUEST_PROBE_MAX_PER_RUN);
    assert.equal(first[0]!.endpointId, ids.at(-1));
    await db.execute(sql`UPDATE x402_endpoints SET status = 'delisted' WHERE id = ${ids.at(-1)}::uuid`);
    await db.execute(sql`UPDATE x402_endpoints SET automated_access_prohibited = true WHERE id = ${ids.at(-2)}::uuid`);
    const left = (await selectSellerRequestProbeCandidates(db)).map((r) => r.endpointId);
    assert.deepEqual(left, ids.slice(0, -2).reverse());
  });
}

function rowsOfBlind(raw: unknown): string[] {
  const list = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { id: string }[];
  return list.map((r) => r.id);
}

function rowCount(raw: unknown): number {
  const list = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { n: number | string }[];
  return Number(list[0]?.n ?? 0);
}