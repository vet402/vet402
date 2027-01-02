// 届いた active 出品の L0 2 日 cadence（優先組 5）。
//
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test \
//   python3 /Users/takeshi/Takeshi_Automation/output/1223/factory/memcap.py -- \
//   timeout 300 npx tsx --test --test-force-exit --test-concurrency=1 tests/l0-delivered-cadence.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  DELIVERED_CADENCE_PER_COVERAGE_RUN,
  DELIVERED_CADENCE_PRIORITY_CLASS,
  deliveredCadenceCoverageSelectSql,
} from "@/lib/observatory/l0-delivered-cadence";
import { PRIORITY_CLASS } from "@/lib/observatory/reprobe-priority-const";
import { publishedVerdict } from "@/lib/observatory/l0-verdict";
import { PRIORITY_MIN_PROBE_AGE_MINUTES } from "@/lib/observatory/reprobe-priority-const";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l0 delivered cadence (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { selectReprobePriority } = await import("@/lib/observatory/reprobe-priority");
    const { countDeliveredCadenceUnprobeable } = await import("@/lib/observatory/l0-delivered-cadence");
    const { reprobePrioritySql } = await import("@/lib/observatory/reprobe-priority");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    await db.execute(sql`
      TRUNCATE x402_l1_purchases, x402_l0_probes, x402_endpoints, disputes, record_subscriptions,
        x402_catalog_snapshots, x402_delisting_events, correction_log, job_leases
    `);
    const endpoint = async (input: {
      key: string;
      url: string;
      source: string;
      status?: string;
      seenDaysAgo?: number;
    }) =>
      rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source, last_seen_at, first_seen_at
          ) VALUES (
            ${input.key}, ${input.url}, 'GET', 'eip155:8453', '0xpay', '1000', '0xusdc',
            ${input.status ?? "active"}, ${input.source},
            now() - make_interval(days => ${input.seenDaysAgo ?? 1}),
            now() - make_interval(days => ${input.seenDaysAgo ?? 1})
          ) RETURNING id::text AS id`),
      )[0].id;
    let purchaseSeq = 0;
    const probe = async (id: string, hoursAgo: number, verdict = "pass") =>
      db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
        VALUES (${id}::uuid, now() - make_interval(secs => ${Math.round(hoursAgo * 3600)}), 'GET', ${verdict}, 402)`);
    const delivered = async (
      id: string,
      opts: { daysAgo?: number; sellerRequestId?: string; http?: number } = {},
    ) => {
      purchaseSeq += 1;
      const txHash = `0x${purchaseSeq.toString(16).padStart(64, "0")}`;
      return db.execute(sql`
        INSERT INTO x402_l1_purchases (
          endpoint_id, network, status, amount_units, asset, pay_to, payer, tx_hash,
          http_status_paid, payload_non_empty, settlement_verified_at, attempted_at, raw_response_meta
        ) VALUES (
          ${id}::uuid, 'eip155:8453', 'settled', '1000', '0xusdc', '0xpay',
          '0x0000000000000000000000000000000000000001', ${txHash},
          ${opts.http ?? 200}, true, now(),
          now() - make_interval(days => ${opts.daysAgo ?? 5}),
          ${opts.sellerRequestId ? JSON.stringify({ sellerRequestId: opts.sellerRequestId }) : null}::jsonb
        )`);
    };
    return { db, sql, rows, endpoint, probe, delivered, selectReprobePriority, countDeliveredCadenceUnprobeable, reprobePrioritySql };
  }

  test("どの source でも 41h probe は選ばれ、39h は選ばれない", async () => {
    const { db, endpoint, probe, delivered, selectReprobePriority } = await setup();
    const sources = [
      "cdp_bazaar",
      "circle_discovery",
      "vet402_delivery_ledger",
      "vet402_evm_lane",
      "seller_retest_request",
      "pay_skills",
      "a_catalog_added_later",
    ] as const;
    const picked: string[] = [];
    const skipped: string[] = [];
    for (const source of sources) {
      const stale = await endpoint({ key: `${source}-stale`, url: `https://${source}-stale.example/p`, source });
      await delivered(stale, {
        sellerRequestId: source === "seller_retest_request" ? "kristo-2026-12-06-signal" : undefined,
      });
      await probe(stale, 41);
      picked.push(stale);
      const never = await endpoint({ key: `${source}-never`, url: `https://${source}-never.example/p`, source });
      await delivered(never, {
        sellerRequestId: source === "seller_retest_request" ? "kristo-2026-12-06-signal" : undefined,
      });
      picked.push(never);
      const fresh = await endpoint({ key: `${source}-fresh`, url: `https://${source}-fresh.example/p`, source });
      await delivered(fresh, {
        sellerRequestId: source === "seller_retest_request" ? "kristo-2026-12-06-signal" : undefined,
      });
      await probe(fresh, 39);
      skipped.push(fresh);
    }
    const cand = await selectReprobePriority(db, 50, false);
    for (const id of picked) {
      assert.ok(
        cand.some((c) => c.id === id && c.priorityClass === DELIVERED_CADENCE_PRIORITY_CLASS),
        `expected stale ${id} in delivered cadence`,
      );
    }
    for (const id of skipped) {
      assert.equal(
        cand.some((c) => c.id === id),
        false,
        `fresh ${id} must not be in priority`,
      );
    }
  });

  test("届いていない・delisted・path template・31 日前の届きは入らない", async () => {
    const { db, endpoint, probe, delivered, selectReprobePriority } = await setup();
    const noDelivery = await endpoint({ key: "nd", url: "https://nd.example/p", source: "cdp_bazaar" });
    await probe(noDelivery, 50);
    const delisted = await endpoint({
      key: "dl",
      url: "https://dl.example/p",
      source: "cdp_bazaar",
      status: "delisted",
    });
    await delivered(delisted);
    await probe(delisted, 50);
    const tmpl = await endpoint({ key: "tm", url: "https://tm.example/v1/:id", source: "cdp_bazaar" });
    await delivered(tmpl);
    await probe(tmpl, 50);
    const old = await endpoint({ key: "old", url: "https://old.example/p", source: "cdp_bazaar" });
    await delivered(old, { daysAgo: 31 });
    await probe(old, 50);
    const cand = await selectReprobePriority(db, 50, false);
    for (const id of [noDelivery, delisted, tmpl, old]) {
      assert.equal(cand.some((c) => c.id === id), false, id);
    }
  });

  test("1 ホスト 20 件でも優先組 5 は 5 件まで・宣言ずれの組が先", async () => {
    const { db, endpoint, probe, delivered, selectReprobePriority, sql } = await setup();
    const host = "crowded.example";
    const driftIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const id = await endpoint({
        key: `c-${i}`,
        url: `https://${host}/p${i}`,
        source: "cdp_bazaar",
      });
      await delivered(id);
      await probe(id, 45, "fail");
      if (i < 3) driftIds.push(id);
    }
    for (const id of driftIds) {
      await db.execute(sql`
        UPDATE x402_l0_probes SET raw_response_meta = ${JSON.stringify({
          declared: { amount: "9999", asset: "0xusdc", payTo: "0xpay", network: "eip155:8453" },
        })}::jsonb,
          fail_reason = 'price_mismatch'
        WHERE endpoint_id = ${id}::uuid`);
      await db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
        SELECT endpoint_id, probed_at - interval '1 hour', method, verdict, http_status, fail_reason, raw_response_meta
        FROM x402_l0_probes WHERE endpoint_id = ${id}::uuid ORDER BY probed_at DESC LIMIT 1`);
    }
    const cand = await selectReprobePriority(db, 50, false);
    const cadenceOnHost = cand.filter(
      (c) => c.resourceUrl.includes(host) && c.priorityClass === DELIVERED_CADENCE_PRIORITY_CLASS,
    );
    assert.ok(cadenceOnHost.length <= 5);
    const drift = cand.find((c) => driftIds.includes(c.id));
    assert.equal(drift?.priorityClass, PRIORITY_CLASS.declarationDrift);
    if (cadenceOnHost.length > 0 && drift) {
      assert.ok(cand.indexOf(drift) < cand.indexOf(cadenceOnHost[0]!));
    }
  });

  test("形の分からない seller_retest_request は選ばれず、要約の数に入る", async () => {
    const { db, endpoint, probe, delivered, selectReprobePriority, countDeliveredCadenceUnprobeable } = await setup();
    const bad = await endpoint({
      key: "sr-bad",
      url: "https://sr-bad.example/p",
      source: "seller_retest_request",
    });
    await delivered(bad, { sellerRequestId: "not-in-catalog-id" });
    await probe(bad, 45);
    const good = await endpoint({
      key: "sr-good",
      url: "https://sr-good.example/p",
      source: "seller_retest_request",
    });
    await delivered(good, { sellerRequestId: "kristo-2026-12-06-signal" });
    await probe(good, 45);
    const cand = await selectReprobePriority(db, 50, false);
    assert.equal(cand.some((c) => c.id === bad), false);
    assert.ok(cand.some((c) => c.id === good && c.priorityClass === DELIVERED_CADENCE_PRIORITY_CLASS));
    assert.equal(await countDeliveredCadenceUnprobeable(), 1);
  });

  test("公開連続 fail: 間に unverified が挟まると BLOCK に数えない／2 本 fail は fail", () => {
    assert.equal(publishedVerdict(["fail", "unverified", "fail"]), "unverified");
    assert.equal(publishedVerdict(["fail", "fail"]), "fail");
    assert.ok(PRIORITY_MIN_PROBE_AGE_MINUTES >= 60, "runner spacing before 2nd probe within one hour");
  });

  test("EXPLAIN ANALYZE: reprobePrioritySql", async (t) => {
    const { db, sql, rows, reprobePrioritySql } = await setup();
    let n = Number(rows<{ c: number }>(await db.execute(sql`SELECT count(*)::int AS c FROM x402_endpoints`))[0]?.c ?? 0);
    if (n < 5_000 && process.env.L0_CADENCE_SEED_EXPLAIN === "1") {
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source, last_seen_at, first_seen_at)
        SELECT 'bench-' || g, 'https://bench-' || g || '.example/p', 'GET', 'eip155:8453', '0xpay', '1000', '0xusdc', 'active', 'cdp_bazaar', now(), now()
        FROM generate_series(1, 20000) g`);
      for (let batch = 0; batch < 10; batch++) {
        await db.execute(sql`
          INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
          SELECT e.id, now() - make_interval(hours => 50 + (${batch} % 10)), 'GET', 'pass', 402
          FROM x402_endpoints e WHERE e.resource_key LIKE 'bench-%'`);
      }
      n = Number(rows<{ c: number }>(await db.execute(sql`SELECT count(*)::int AS c FROM x402_endpoints`))[0]?.c ?? 0);
    }
    if (n < 5_000) {
      t.skip("endpoint count < 5000; set L0_CADENCE_SEED_EXPLAIN=1 to seed bench data");
      return;
    }
    const plan = rows<{ "QUERY PLAN": string }>(
      await db.execute(sql`EXPLAIN (ANALYZE, TIMING, FORMAT TEXT) ${reprobePrioritySql(50, false, 0, false)}`),
    );
    const line = plan.map((r) => r["QUERY PLAN"]).join("\n");
    const ms = /Execution Time: ([0-9.]+) ms/.exec(line)?.[1];
    assert.ok(ms !== undefined, `missing Execution Time in plan:\n${line.slice(0, 500)}`);
    assert.ok(Number(ms) < 120_000, `explain too slow: ${ms} ms`);
  });

  async function setupCoverage() {
    const base = await setup();
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { randomUUID } = await import("node:crypto");
    const schema = await import("@/lib/db/schema");
    const mkNoise = async (i: number) => {
      const id = randomUUID();
      await base.db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: `noise-${i}`,
        resourceUrl: `https://noise-${i}.example/p`,
        method: "GET",
        priceAmount: "1000",
        payTo: "0xpay",
        network: "eip155:8453",
        status: "active",
        source: "cdp_bazaar",
        lastSeenAt: new Date(),
        firstSeenAt: new Date(Date.now() - i * 1000),
      });
      return id;
    };
    const fetchUrls = () => {
      const seen: string[] = [];
      const fetchImpl = async (url: string) => {
        seen.push(url);
        return new Response("{}", { status: 500 });
      };
      return { seen, fetchImpl };
    };
    const coverageIds = async () =>
      base
        .rows<{ id: string }>(await base.db.execute(deliveredCadenceCoverageSelectSql(DELIVERED_CADENCE_PER_COVERAGE_RUN)))
        .map((r) => r.id);
    return { ...base, runL0ProbeBatch, mkNoise, fetchUrls, coverageIds };
  }

  test("coverage の回: 購入済み未 L0 40 件超の届いた店が、主候補の頭 40 より先に測られる", async () => {
    const { endpoint, probe, delivered, mkNoise, runL0ProbeBatch, fetchUrls, coverageIds } = await setupCoverage();
    const targetUrl = "https://cadence-buried.example/p";
    const buried: string[] = [];
    for (let i = 0; i < 42; i++) {
      const id = await endpoint({
        key: `buried-${i}`,
        url: `https://buried-${i}.example/p`,
        source: "cdp_bazaar",
        seenDaysAgo: 100 - i,
      });
      await delivered(id);
      await probe(id, 41);
      buried.push(id);
    }
    const targetId = await endpoint({
      key: "cadence-buried",
      url: targetUrl,
      source: "cdp_bazaar",
      seenDaysAgo: 500,
    });
    await delivered(targetId);
    await probe(targetId, 50);
    for (let i = 0; i < 60; i++) await mkNoise(i);
    const ids = await coverageIds();
    assert.equal(ids[0], targetId, "届いた店 SELECT は古い first_seen を先頭に並べる");
    const { seen, fetchImpl } = fetchUrls();
    const s = await runL0ProbeBatch({ tier: "coverage", limit: 1, concurrency: 1, fetchImpl, skipPriority: true });
    assert.ok(s.deliveredCadenceSelected !== undefined && s.deliveredCadenceSelected >= 1);
    assert.equal(seen[0], targetUrl);
  });

  test("組 5 と coverage の専用 SELECT は同じ fixture で同じ endpoint 集合", async () => {
    const { endpoint, probe, delivered, selectReprobePriority, coverageIds, db } = await setupCoverage();
    const ids = {
      stale: await endpoint({ key: "eq-stale", url: "https://eq-stale.example/p", source: "cdp_bazaar" }),
      never: await endpoint({ key: "eq-never", url: "https://eq-never.example/p", source: "pay_skills" }),
      fresh: await endpoint({ key: "eq-fresh", url: "https://eq-fresh.example/p", source: "cdp_bazaar" }),
      nod: await endpoint({ key: "eq-nod", url: "https://eq-nod.example/p", source: "cdp_bazaar" }),
    };
    await delivered(ids.stale);
    await delivered(ids.never);
    await delivered(ids.fresh);
    await probe(ids.stale, 41);
    await probe(ids.fresh, 39);
    const priority = (await selectReprobePriority(db, 500, false))
      .filter((c) => c.priorityClass === DELIVERED_CADENCE_PRIORITY_CLASS)
      .map((c) => c.id)
      .sort();
    const coverage = (await coverageIds()).sort();
    assert.deepEqual(coverage, priority);
    assert.ok(coverage.includes(ids.stale));
    assert.ok(coverage.includes(ids.never));
    assert.ok(!coverage.includes(ids.fresh));
    assert.ok(!coverage.includes(ids.nod));
  });

  test("coverage 専用 SELECT: 201 件で 200・主候補と id が重なっても 1 度だけ測る", async () => {
    const { endpoint, probe, delivered, runL0ProbeBatch, fetchUrls, coverageIds, db, sql, rows } = await setupCoverage();
    const overlap = await endpoint({
      key: "overlap",
      url: "https://overlap-delivered.example/p",
      source: "cdp_bazaar",
    });
    await delivered(overlap);
    await probe(overlap, 45);
    for (let i = 0; i < 210; i++) {
      const id = await endpoint({
        key: `bulk-${i}`,
        url: `https://bulk-${i}.example/p`,
        source: "cdp_bazaar",
        seenDaysAgo: 2,
      });
      await delivered(id);
      await probe(id, 45);
    }
    assert.equal((await coverageIds()).length, 200);
    assert.equal(DELIVERED_CADENCE_PER_COVERAGE_RUN, 200);
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
      SELECT e.id, now() - interval '10 days', 'GET', 'pass', 402
      FROM x402_endpoints e WHERE e.resource_key = 'overlap'`);
    const { seen, fetchImpl } = fetchUrls();
    const s = await runL0ProbeBatch({
      tier: "coverage",
      limit: 8,
      concurrency: 3,
      fetchImpl,
      skipPriority: true,
    });
    const overlapSeen = seen.filter((u) => u.includes("overlap-delivered.example"));
    assert.equal(overlapSeen.length, 1);
    const probeRows = await db.execute(sql`
      SELECT count(*)::int AS n FROM x402_l0_probes
      WHERE endpoint_id = ${overlap}::uuid AND probed_at > now() - interval '1 hour'`);
    assert.equal(Number(rows<{ n: number }>(probeRows)[0]?.n ?? 0), 1);
    assert.ok(s.deliveredCadenceSelected !== undefined && s.deliveredCadenceSelected >= 1);
    assert.equal(new Set(seen).size, seen.length);
    const hostHits = seen.map((u) => new URL(u).hostname);
    const perHost = new Map<string, number>();
    for (const h of hostHits) perHost.set(h, (perHost.get(h) ?? 0) + 1);
    for (const [, n] of perHost) assert.ok(n <= 3, "ceil(8/3) 登録ドメインあたりの頭打ち");
  });

  test("届いた店 SELECT が切れても普通の候補を測る", async () => {
    const { endpoint, probe, delivered, mkNoise, runL0ProbeBatch, fetchUrls } = await setupCoverage();
    const noise = await endpoint({
      key: "fallback-noise",
      url: "https://fallback-noise.example/p",
      source: "cdp_bazaar",
    });
    await probe(noise, 10);
    for (let i = 0; i < 5; i++) await mkNoise(i);
    const { seen, fetchImpl } = fetchUrls();
    const s = await runL0ProbeBatch({
      tier: "coverage",
      limit: 3,
      concurrency: 2,
      skipPriority: true,
      deliveredCadenceCoverageSelectCapMs: 1,
      fetchImpl,
    });
    assert.ok(s.probed >= 1, JSON.stringify(s));
    assert.ok(seen.some((u) => u.includes("fallback-noise.example")));
    assert.ok(s.capped.includes("delivered_cadence_select"));
  });
}