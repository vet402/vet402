// coverage: 購入済みで 7 日 L0 無しの先頭組（実 DB・2026-12-24）。
// Run: TEST_DATABASE_URL=postgres:///l0paid_local npx tsx --test --test-force-exit --test-concurrency=1 tests/l0-coverage-paid-unprobed-priority.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
import { l0CoverageProbeWhereSql } from "@/lib/observatory/coverage";
import { L0_COVERAGE_PAID_UNPROBED_PER_RUN } from "@/lib/observatory/l0-coverage7d";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l0 coverage paid unprobed (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const payTo = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
  const chain = "eip155:8453";
  const celo = "eip155:42220";

  test("候補 SELECT は paid CTE を使い EXPLAIN で Seq Scan 全表 x402_endpoints を避けられる形", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { l0CoverageHostReceiptCteSql, l0CoverageHostReceiptJoinSql, l0OrderBy } = await import("@/lib/observatory/coverage");
    const { l0CoveragePaidPurchaseCteSql, l0CoveragePaidPurchaseJoinSql } = await import("@/lib/observatory/l0-coverage7d");
    const db = getDb()!;
    const q = sql`
      EXPLAIN (FORMAT TEXT)
      WITH ${l0CoverageHostReceiptCteSql(true)}, ${l0CoveragePaidPurchaseCteSql()}
      SELECT e.id
      FROM x402_endpoints e
      ${sql`${l0CoverageHostReceiptJoinSql()} ${l0CoveragePaidPurchaseJoinSql()}`}
      LEFT JOIN LATERAL (
        SELECT max(p.probed_at) AS last_probed_at, count(*)::int AS probe_count,
               (SELECT p2.verdict FROM x402_l0_probes p2 WHERE p2.endpoint_id = e.id ORDER BY p2.probed_at DESC LIMIT 1) AS last_verdict,
               false AS rule_change_reprobe
        FROM x402_l0_probes p WHERE p.endpoint_id = e.id
      ) lp ON true
      WHERE ${l0CoverageProbeWhereSql()}
      ORDER BY ${l0OrderBy("coverage")}
      LIMIT 50`;
    const raw = await db.execute(q);
    const lines = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { "QUERY PLAN": string }[];
    const plan = lines.map((r) => r["QUERY PLAN"] ?? Object.values(r)[0]).join("\n");
    assert.match(plan, /x402_l1_purchases/, plan);
    assert.match(plan, /btrim\(s\.payer\)/, plan);
    assert.match(plan, /status = ANY.*settled.*settle_claimed|Filter:.*settle/, plan);
    assert.doesNotMatch(plan, /^Seq Scan on x402_endpoints e$/m, plan);
  });

  test("購入済み未 L0 が先頭・上限超は通常並び・失敗購入のみ・delisted・7 日内 L0・依頼 source は sellerRequestId 無しで送信0", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`);

    const mk = async (opts: {
      url: string;
      method?: string;
      network?: string;
      source?: string;
      status?: "active" | "delisted";
      firstSeenMs?: number;
    }) => {
      const id = randomUUID();
      const path = opts.url.replace(/^https:\/\//, "");
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: path,
        resourceUrl: opts.url,
        method: opts.method ?? "GET",
        priceAmount: "1000",
        payTo,
        network: opts.network ?? chain,
        source: opts.source ?? "cdp_bazaar",
        status: opts.status ?? "active",
        lastSeenAt: new Date(),
        firstSeenAt: new Date(Date.now() - (opts.firstSeenMs ?? 0)),
      });
      return id;
    };
    const buy = async (endpointId: string, status: string) => {
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status,
        network: chain,
        spentUnits: "1000",
        amountUnits: "1000",
        attemptedAt: new Date(),
        txHash: `0x${randomUUID().replace(/-/g, "")}`,
      });
    };
    const probe = async (endpointId: string, daysAgo: number) => {
      await db.insert(schema.x402L0Probes).values({
        endpointId,
        method: "GET",
        verdict: "pass",
        probedAt: new Date(Date.now() - daysAgo * 86_400_000),
      });
    };

    const paidPriority = await mk({ url: "https://paid-priority.example/a", firstSeenMs: 1_000_000 });
    await buy(paidPriority, "settled");

    const paidClaimed = await mk({
      url: "https://celo-paid.example/b?q=1",
      method: "POST",
      network: celo,
      firstSeenMs: 900_000,
    });
    await buy(paidClaimed, "settle_claimed");

    const paidOldL0 = await mk({ url: "https://paid-old-l0.example/c", firstSeenMs: 800_000 });
    await buy(paidOldL0, "settled");
    await probe(paidOldL0, 10);

    const paidRecentL0 = await mk({ url: "https://paid-recent-l0.example/d", firstSeenMs: 700_000 });
    await buy(paidRecentL0, "settled");
    await probe(paidRecentL0, 2);

    const failOnly = await mk({ url: "https://fail-only.example/e", firstSeenMs: 600_000 });
    await buy(failOnly, "settle_failed");

    const no402Only = await mk({ url: "https://no402-only.example/f", firstSeenMs: 500_000 });
    await buy(no402Only, "no_402");

    const delisted = await mk({ url: "https://delisted.example/g", status: "delisted", firstSeenMs: 400_000 });
    await buy(delisted, "settled");

    const retest = await mk({
      url: "https://retest.example/h",
      source: SELLER_RETEST_REQUEST_SOURCE,
      firstSeenMs: 300_000,
    });
    await buy(retest, "settled");

    for (let i = 0; i < L0_COVERAGE_PAID_UNPROBED_PER_RUN + 5; i++) {
      const id = await mk({ url: `https://bulk-fill.example/n/${i}`, firstSeenMs: 200_000 + i });
      await buy(id, "settled");
    }

    await mk({ url: "https://skinny-never.example/z", firstSeenMs: 50_000 });

    const seen: string[] = [];
    const host = (u: string) => new URL(u).hostname;
    const fetchImpl = async (url: string) => {
      seen.push(url);
      return new Response("{}", { status: 500 });
    };

    await runL0ProbeBatch({
      tier: "coverage",
      limit: L0_COVERAGE_PAID_UNPROBED_PER_RUN + 8,
      concurrency: 6,
      fetchImpl,
      skipPriority: true,
    });
    const paidHeadIdx = seen.findIndex((u) => host(u) === "paid-priority.example");
    assert.ok(paidHeadIdx >= 0 && paidHeadIdx <= 7, `購入済み未 L0 は送信の先頭付近（index=${paidHeadIdx} / ${seen.length}）`);

    const classSql = await import("@/lib/observatory/l0-coverage7d");
    const { sql: dsql } = await import("drizzle-orm");
    assert.ok(seen.some((u) => host(u) === "paid-priority.example"), `購入済み未 L0 が選ばれる（${seen.join(", ")}）`);
    assert.ok(seen.some((u) => host(u) === "celo-paid.example"), "POST・クエリ・Celo も候補に入る");
    assert.ok(seen.some((u) => host(u) === "paid-old-l0.example"), "7 日より前の L0 のみの購入済みも先頭組");
    const recentId = (
      await db.execute(
        dsql`SELECT id::text FROM x402_endpoints WHERE resource_url LIKE '%paid-recent-l0.example%'`,
      )
    ) as unknown;
    const recentList = Array.isArray(recentId) ? recentId : ((recentId as { rows?: unknown[] }).rows ?? []);
    const recentEp = (recentList[0] as { id: string })?.id;
    assert.ok(recentEp, "fixture");
    const recentTier = await db.execute(dsql`
      WITH ${classSql.l0CoveragePaidPurchaseCteSql()}
      SELECT CASE WHEN ${classSql.l0CoveragePaidUnprobedSql()} AND row_number() OVER (
        PARTITION BY ${classSql.l0CoveragePaidUnprobedSql()}
        ORDER BY lp.last_probed_at ASC NULLS FIRST, e.first_seen_at ASC, e.id ASC
      ) <= ${L0_COVERAGE_PAID_UNPROBED_PER_RUN} THEN -1 ELSE 0 END AS tier
      FROM x402_endpoints e ${classSql.l0CoveragePaidPurchaseJoinSql()}
      LEFT JOIN LATERAL (SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id) lp ON true
      WHERE e.id = ${recentEp}::uuid`);
    const rt = Array.isArray(recentTier) ? recentTier : ((recentTier as { rows?: unknown[] }).rows ?? []);
    assert.notEqual((rt[0] as { tier: number }).tier, -1, "7 日内 L0 は先頭組に入らない");
    const tierNotPaidHead = async (urlPart: string, label: string) => {
      const er = await db.execute(dsql`SELECT id::text AS id FROM x402_endpoints WHERE resource_url LIKE ${`%${urlPart}%`}`);
      const el = Array.isArray(er) ? er : ((er as { rows?: unknown[] }).rows ?? []);
      const eid = (el[0] as { id: string })?.id;
      assert.ok(eid, label);
      const tr = await db.execute(dsql`
        WITH ${classSql.l0CoveragePaidPurchaseCteSql()}
        SELECT (${classSql.l0CoveragePaidUnprobedSql()})::boolean AS paid_head
        FROM x402_endpoints e ${classSql.l0CoveragePaidPurchaseJoinSql()}
        LEFT JOIN LATERAL (SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id) lp ON true
        WHERE e.id = ${eid}::uuid`);
      const tl = Array.isArray(tr) ? tr : ((tr as { rows?: unknown[] }).rows ?? []);
      assert.equal((tl[0] as { paid_head: boolean }).paid_head, false, label);
    };
    await tierNotPaidHead("fail-only.example", "settle_failed のみは先頭組に入らない");
    await tierNotPaidHead("no402-only.example", "no_402 のみは先頭組に入らない");
    assert.ok(!seen.some((u) => host(u) === "delisted.example"), "delisted は入らない");
    assert.ok(!seen.some((u) => host(u) === "retest.example"), "依頼 source で sellerRequestId が無い行は叩かない");
    const bulkSeen = seen.filter((u) => host(u) === "bulk-fill.example");
    assert.ok(bulkSeen.length <= 8, `登録ドメイン上限（1 回 limit 48・6 レーン → perDomain 8）内（bulk=${bulkSeen.length}）`);
    const rankQ = dsql`
      WITH ${classSql.l0CoveragePaidPurchaseCteSql()}
      SELECT count(*)::int AS n FROM (
        SELECT CASE WHEN ${classSql.l0CoveragePaidUnprobedSql()} AND row_number() OVER (
          PARTITION BY ${classSql.l0CoveragePaidUnprobedSql()}
          ORDER BY lp.last_probed_at ASC NULLS FIRST, e.first_seen_at ASC, e.id ASC
        ) <= ${L0_COVERAGE_PAID_UNPROBED_PER_RUN} THEN -1 ELSE 0 END AS tier
        FROM x402_endpoints e
        ${classSql.l0CoveragePaidPurchaseJoinSql()}
        LEFT JOIN LATERAL (
          SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id
        ) lp ON true
        WHERE ${l0CoverageProbeWhereSql()}
      ) x WHERE tier = -1`;
    const rankRows = await db.execute(rankQ);
    const rankList = Array.isArray(rankRows) ? rankRows : ((rankRows as { rows?: unknown[] }).rows ?? []);
    const eligQ = dsql`
      WITH ${classSql.l0CoveragePaidPurchaseCteSql()}
      SELECT count(*)::int AS n FROM x402_endpoints e ${classSql.l0CoveragePaidPurchaseJoinSql()}
      LEFT JOIN LATERAL (SELECT max(p.probed_at) AS last_probed_at FROM x402_l0_probes p WHERE p.endpoint_id = e.id) lp ON true
      WHERE ${l0CoverageProbeWhereSql()}
        AND ${classSql.l0CoveragePaidUnprobedSql()}`;
    const eligRows = await db.execute(eligQ);
    const eligList = Array.isArray(eligRows) ? eligRows : ((eligRows as { rows?: unknown[] }).rows ?? []);
    const eligible = Number((eligList[0] as { n: number }).n);
    const headN = Number((rankList[0] as { n: number }).n);
    assert.equal(headN, Math.min(L0_COVERAGE_PAID_UNPROBED_PER_RUN, eligible), "先頭組は min(40, 購入済み未 L0)");
    assert.ok(seen.some((u) => host(u) === "skinny-never.example"), "未購入も通常並びで残り枠へ");
  });

  test("同一ホスト 10 件の購入済み未 L0 でも hostSpread で交互に選ばれる", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases`);

    const mk = async (host: string, n: number) => {
      const id = randomUUID();
      const url = `https://${host}/api/${n}`;
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: `${host}/api/${n}`,
        resourceUrl: url,
        method: "GET",
        priceAmount: "1000",
        payTo,
        network: chain,
        status: "active",
        lastSeenAt: new Date(),
        firstSeenAt: new Date(Date.now() - n * 60_000),
      });
      await db.insert(schema.x402L1Purchases).values({
        endpointId: id,
        status: "settled",
        network: chain,
        spentUnits: "1",
        amountUnits: "1",
        attemptedAt: new Date(),
        txHash: `0x${randomUUID().replace(/-/g, "")}`,
      });
      return url;
    };
    for (let i = 0; i < 10; i++) await mk("mono.example", i);
    await mk("other.example", 0);

    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      return new Response("{}", { status: 500 });
    };
    await runL0ProbeBatch({ tier: "coverage", limit: 12, concurrency: 4, fetchImpl, skipPriority: true });
    const mono = seen.filter((u) => new URL(u).hostname === "mono.example");
    assert.ok(mono.length >= 3 && mono.length < 10, `1 ホストに偏りすぎない（mono=${mono.length} / ${seen.length}）`);
    assert.ok(seen.some((u) => new URL(u).hostname === "other.example"));
    const monoIdx = seen.map((u, i) => (new URL(u).hostname === "mono.example" ? i : -1)).filter((i) => i >= 0);
    const otherIdx = seen.findIndex((u) => new URL(u).hostname === "other.example");
    assert.ok(otherIdx >= 0 && otherIdx < monoIdx[monoIdx.length - 1]!, `other が mono の塊の前に混ざる（other@${otherIdx} mono@${monoIdx.join(",")}）`);
  });
}