import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  REPUTATION_DETAIL_READ_LIMIT,
  collectReputationHostsReference,
  pickReputationHosts,
  pickReputationHostsFromEligibility,
  reputationPrefixEligibilityFromDetails,
  sellerReputationCrossLinkHref,
  sellerReputationCrossLinkHrefWithPrefix,
  selectReputationHosts,
  type ReputationPrefixEligibility,
} from "@/lib/sellers/reputation";
import { buildSellerDetail, type SellerBoard, type SellerSummary } from "@/lib/sellers/board";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { getDb } from "@/lib/db/client";

const ROOT = process.cwd();

function summary(p: Partial<SellerSummary> & { host: string }): SellerSummary {
  return {
    host: p.host,
    listings: p.listings ?? 2,
    delivered: p.delivered ?? 2,
    pending: p.pending ?? 0,
    seller: p.seller ?? 0,
    vet402: p.vet402 ?? 0,
    unsorted: p.unsorted ?? 0,
    notPaid: p.notPaid ?? 0,
    notTried: p.notTried ?? 0,
    lastAttemptAt: p.lastAttemptAt ?? "2026-11-16T00:00:00Z",
    rebuyEligible: false,
    rebuyEndpointId: null,
  };
}

const delivered: SellerRowFacts = {
  endpointId: "e1",
  status: "settled",
  httpStatusPaid: 200,
  txHash: "0x" + "aa".repeat(32),
  attemptedAt: "2026-11-16T12:00:00Z",
  network: "eip155:8453",
  method: "GET",
  meta: null,
  schema: null,
  unpaidStatus: null,
  selection: null,
  verifyReason: null,
};

function eligibleDetail(host = "shop.example") {
  return buildSellerDetail(
    host,
    [
      { endpointId: "e1", resourceKey: `${host}/api`, resourceUrl: `https://${host}/api`, method: "GET", priceAmount: "1" },
      { endpointId: "e2", resourceKey: `${host}/v1`, resourceUrl: `https://${host}/v1`, method: "GET", priceAmount: "1" },
    ],
    [delivered, { ...delivered, endpointId: "e2", attemptedAt: "2026-11-16T11:00:00Z" }],
    "2026-11-16T12:00:00Z",
  );
}

test("pickReputationHosts: stops at host and read limits", () => {
  const candidates = Array.from({ length: 80 }, (_, i) => `h${String(i).padStart(2, "0")}.example`);
  const details = new Map(candidates.map((h) => [h, eligibleDetail(h)]));
  const picked = pickReputationHosts(candidates, (h) => details.get(h));
  assert.equal(picked.length, 50);
  assert.equal(picked[0], "h00.example");
});

test("sellerReputationCrossLinkHref links only hosts the cached index (reputation page gate) admits", () => {
  const hosts = [summary({ host: "a.example", delivered: 3 }), summary({ host: "b.example", delivered: 2 })];
  const board: SellerBoard = {
    fetchedAt: "2026-11-16T12:00:00Z",
    sellers: hosts,
    totals: {
      sellers: 2,
      listings: 4,
      sellerRequestListings: 0,
      sellersTried: 2,
      delivered: 5,
      pending: 0,
      seller: 0,
      vet402: 0,
      unsorted: 0,
      notPaid: 0,
      notTried: 0,
    },
    groups: [],
  };
  const da = eligibleDetail("a.example");
  const db = eligibleDetail("b.example");
  const prefix = new Map<string, (typeof da) | null>([
    ["a.example", da],
    ["b.example", db],
  ]);
  assert.equal(sellerReputationCrossLinkHref(da, board, prefix), "/x402/sellers/a.example");
  assert.equal(sellerReputationCrossLinkHref(db, board, prefix), "/x402/sellers/b.example");
  // Page detail is eligible but the cached index (what /x402/sellers/[host] checks) does not have it yet: no link.
  assert.equal(sellerReputationCrossLinkHrefWithPrefix(da, board, {}), null);
  assert.equal(sellerReputationCrossLinkHrefWithPrefix(da, board, { "b.example": true }), null);
  assert.equal(sellerReputationCrossLinkHrefWithPrefix(da, board, { "a.example": true }), "/x402/sellers/a.example");
});

test("reputation prefix eligibility matches Map path after JSON round-trip (unstable_cache shape)", () => {
  const hosts = [summary({ host: "a.example", delivered: 3 }), summary({ host: "b.example", delivered: 2 })];
  const board: SellerBoard = {
    fetchedAt: "2026-11-16T12:00:00Z",
    sellers: hosts,
    totals: {
      sellers: 2,
      listings: 4,
      sellerRequestListings: 0,
      sellersTried: 2,
      delivered: 5,
      pending: 0,
      seller: 0,
      vet402: 0,
      unsorted: 0,
      notPaid: 0,
      notTried: 0,
    },
    groups: [],
  };
  const da = eligibleDetail("a.example");
  const db = eligibleDetail("b.example");
  const prefix = new Map<string, (typeof da) | null>([
    ["a.example", da],
    ["b.example", db],
  ]);
  const eligibility = reputationPrefixEligibilityFromDetails(prefix);
  const thawed = JSON.parse(JSON.stringify(eligibility)) as ReputationPrefixEligibility;
  const candidates = selectReputationHosts(board.sellers, board.sellers.length);
  assert.deepEqual(
    pickReputationHostsFromEligibility(candidates, (h) => thawed[h] === true),
    pickReputationHosts(candidates, (h) => prefix.get(h) ?? null),
  );
  assert.equal(sellerReputationCrossLinkHrefWithPrefix(da, board, thawed), sellerReputationCrossLinkHref(da, board, prefix));
  assert.equal(sellerReputationCrossLinkHrefWithPrefix(db, board, thawed), sellerReputationCrossLinkHref(db, board, prefix));
});

test("readSellerDetailsBatch issues at most five DB round-trips for many hosts", async () => {
  const { readSellerDetailsBatch } = await import("@/lib/sellers/reader");
  const hosts = Array.from({ length: REPUTATION_DETAIL_READ_LIMIT }, (_, i) => `h${i}.example`);
  const endpointId = (i: number, j: number) =>
    `00000000-0000-4000-8000-${(i * 2 + j).toString(16).padStart(12, "0")}`;
  const endpointRows = hosts.flatMap((host, i) =>
    [0, 1].map((j) => ({
      host,
      endpoint_id: endpointId(i, j),
      resource_key: `${host}/api${j}`,
      resource_url: `https://${host}/api${j}`,
      method: "GET",
      price_amount: "1",
      nb_cooldown_newest: null,
      nb_settled: 2,
    })),
  );
  const purchaseRows = hosts.flatMap((_, i) =>
    [0, 1].flatMap((j) => [
      {
        endpoint_id: endpointId(i, j),
        status: "settled",
        http_status_paid: 200,
        tx_hash: "0x" + "ab".repeat(32),
        attempted_at: "2026-11-16T12:00:00Z",
        network: "eip155:8453",
      },
      {
        endpoint_id: endpointId(i, j),
        status: "settled",
        http_status_paid: 200,
        tx_hash: "0x" + "ac".repeat(32),
        attempted_at: "2026-11-16T11:00:00Z",
        network: "eip155:8453",
      },
    ]),
  );
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      if (calls === 1) return { rows: endpointRows };
      if (calls === 2) return { rows: purchaseRows };
      return { rows: [] };
    },
  };
  const map = await readSellerDetailsBatch(db as never, hosts);
  assert.ok(calls >= 4, `expected full batch path (≥4 DB round-trips), got ${calls}`);
  assert.ok(calls <= 5, `expected at most 5 DB round-trips, got ${calls}`);
  assert.equal(map.size, hosts.length);
});

test("/sellers/[host] does not call getReputationHostsCached (per-request N+1)", () => {
  const src = readFileSync(join(ROOT, "src/app/sellers/[host]/page.tsx"), "utf8");
  assert.doesNotMatch(src, /getReputationHostsCached/);
  assert.match(src, /loadSellerPageReputationCrossLink/);
});

const testDbUrl = process.env.TEST_DATABASE_URL;
if (testDbUrl) {
  test("batch pick matches sequential collectReputationHostsReference", async (t) => {
    assertTestDatabaseIsNotProduction(testDbUrl);
    const db = getDb();
    if (!db) {
      t.skip("database not configured");
      return;
    }
    const { readSellerBoard, readSellerDetail, readSellerDetailsBatch } = await import("@/lib/sellers/reader");
    const board = await readSellerBoard(db);
    const candidates = selectReputationHosts(board.sellers, board.sellers.length);
    const prefix = candidates.slice(0, REPUTATION_DETAIL_READ_LIMIT);
    const [sequential, batchMap] = await Promise.all([
      collectReputationHostsReference(board, (h) => readSellerDetail(db, h)),
      readSellerDetailsBatch(db, prefix),
    ]);
    const batch = pickReputationHosts(candidates, (h) => batchMap.get(h) ?? null);
    assert.deepEqual(batch, sequential);
  });

  test("readSellerDetailsBatch matches per-host readSellerDetail for prefix hosts", async (t) => {
    assertTestDatabaseIsNotProduction(testDbUrl);
    const db = getDb();
    if (!db) {
      t.skip("database not configured");
      return;
    }
    const { readSellerBoard, readSellerDetail, readSellerDetailsBatch } = await import("@/lib/sellers/reader");
    const board = await readSellerBoard(db);
    const candidates = selectReputationHosts(board.sellers, board.sellers.length).slice(0, 8);
    if (candidates.length === 0) {
      t.skip("no reputation candidates in test DB");
      return;
    }
    const batch = await readSellerDetailsBatch(db, candidates);
    for (const host of candidates) {
      const a = await readSellerDetail(db, host);
      const b = batch.get(host) ?? null;
      assert.equal(b?.host ?? null, a?.host ?? null, host);
      if (a && b) {
        assert.equal(b.summary.delivered, a.summary.delivered, host);
        assert.equal(b.listings.length, a.listings.length, host);
      }
    }
  });
}