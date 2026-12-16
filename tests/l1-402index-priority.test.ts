// ============================================================
// 402 Index 未購入 host の優先並び・$0.25 上限・自社除外・同一 host 1 件。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INDEX402_DISCOVERY_SELECTION,
  INDEX402_PRIORITY_HOSTS_PER_RUN,
  INDEX402_PRIORITY_MAX_PRICE_UNITS,
  selectIndex402PriorityIds,
  index402HostListingCounts,
} from "@/lib/observatory/l1-402index-priority";
import { INDEX402_DISCOVERY_SOURCE } from "@/lib/observatory/listing-sources";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { pickCensusRows, pickIndex402Picked, censusHostOf, laneHostOf } from "@/lib/observatory/l1-runner";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";

const ROOT = process.cwd();
const baseUsdc = BASE_USDC.toLowerCase();

test("掲載数の多い unbought host 順・host ごと最安 1 件・上限 N host", () => {
  const keys = ["big.example/a", "big.example/b", "small.example/z"];
  const endpoints = [
    { id: "b-cheap", resourceUrl: "https://big.example/a", network: "eip155:8453", priceAmount: "10000", priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
    { id: "b-mid", resourceUrl: "https://big.example/b", network: "eip155:8453", priceAmount: "50000", priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
    { id: "s1", resourceUrl: "https://small.example/z", network: "eip155:8453", priceAmount: "20000", priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
    { id: "paid-host", resourceUrl: "https://paid.example/x", network: "eip155:8453", priceAmount: "10000", priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
  ];
  const purchases = [{ endpointId: "x", host: "paid.example", spentUnits: 1n }];
  const ids = selectIndex402PriorityIds({ endpoints, purchases, index402Keys: keys, hostsPerRun: 2 });
  assert.deepEqual(ids, ["b-cheap", "s1"]);
});

test("価格 0 は候補に入れない", () => {
  const keys = ["zero.example/x"];
  const endpoints = [
    { id: "z", resourceUrl: "https://zero.example/x", network: "eip155:8453", priceAmount: "0", priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
  ];
  assert.deepEqual(selectIndex402PriorityIds({ endpoints, purchases: [], index402Keys: keys }), []);
  const core = readFileSync(join(ROOT, "src/lib/observatory/l1-402index-priority.ts"), "utf8");
  assert.match(core, /price_amount.*::numeric > 0/s);
});

test("$0.25 超と Base USDC 以外は入れない", () => {
  const keys = ["over.example/x", "sol.example/x"];
  const endpoints = [
    { id: "over", resourceUrl: "https://over.example/x", network: "eip155:8453", priceAmount: String(INDEX402_PRIORITY_MAX_PRICE_UNITS + 1n), priceAsset: baseUsdc, status: "active", source: INDEX402_DISCOVERY_SOURCE },
    { id: "sol", resourceUrl: "https://sol.example/x", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", priceAmount: "10000", priceAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", status: "active", source: INDEX402_DISCOVERY_SOURCE },
  ];
  assert.deepEqual(selectIndex402PriorityIds({ endpoints, purchases: [], index402Keys: keys }), []);
});

test("同一 host を同じ回に二度入れない（pickCensusRows と同じ host 集合）", () => {
  const rows = [
    { id: "a1", resource_url: "https://h.example/1", census_host: "h.example", census_price: "10000" },
    { id: "a2", resource_url: "https://h.example/2", census_host: "h.example", census_price: "20000" },
    { id: "b1", resource_url: "https://other.example/1", census_host: "other.example", census_price: "15000" },
  ];
  const picked = pickCensusRows(rows, 5);
  const hosts = picked.map((c) => c.id);
  assert.equal(new Set(hosts).size, hosts.length);
  assert.deepEqual(hosts, ["a1", "b1"]);
});

test("index402HostListingCounts は resource_key の host を数える", () => {
  const m = index402HostListingCounts(["a.example/x", "a.example/y", "b.example/z"]);
  assert.equal(m.get("a.example"), 2);
  assert.equal(m.get("b.example"), 1);
});

function censusHead(id: string, resourceUrl: string, censusHost: string) {
  return pickCensusRows([{ id, resource_url: resourceUrl, census_price: "10000", census_host: censusHost }], 1)[0]!;
}

test("402 Index 枠は同じ回の他列と host が被れば入れない", () => {
  const lane = censusHead("lane-1", "https://shared.example/lane", "shared.example");
  const fair = censusHead("fair-1", "https://fair-only.example/x", "fair-only.example");
  const index402 = censusHead("idx-dup", "https://shared.example/cheap", "shared.example");
  const index402Ok = censusHead("idx-ok", "https://fresh.example/y", "fresh.example");
  const picked = pickIndex402Picked([index402, index402Ok], {
    laneIds: new Set([lane.id]),
    priorityIds: new Set<string>(),
    otherHeads: [lane, fair],
  });
  assert.deepEqual(
    picked.map((c) => c.id),
    ["idx-ok"],
  );
  assert.equal(censusHostOf(laneHostOf(lane.resourceUrl)), censusHostOf(laneHostOf(index402.resourceUrl)));
});

test("index402TargetsSql は主候補と同じ購入可能条件を掛けて組み立てられる", async () => {
  const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const dialect = new PgDialect();
  const ctx = { limit: 1, laneExclusions: [], firstPurchasesSelectable: true, censusFirstSelectable: true, primaryLazyWalk: false };
  const b = l1TargetsSqlBuilders(ctx);
  const indexSql = dialect.sqlToQuery(b.index402TargetsSql(5)).sql;
  const primarySql = dialect.sqlToQuery(b.targetsSql(true)).sql;
  assert.match(indexSql, /pu\.attempted_at > now\(\) - make_interval/);
  assert.match(indexSql, /settle_claim_refuted/);
  assert.match(primarySql, /pu\.attempted_at > now\(\) - make_interval/);
  const index402Only = indexSql.replace(/\s+/g, " ");
  assert.ok(!/\bpurchaseWhere\b/.test(index402Only), "purchaseWhere は実行時参照ではなく SQL に展開される");
});

test("l1-runner の並びに index402 枠と selection 定数があり、予算・盲検の支払い経路は触っていない", () => {
  const runner = readFileSync(join(ROOT, "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(runner, /INDEX402_DISCOVERY_SELECTION/);
  assert.match(runner, /pickIndex402Picked/);
  assert.match(runner, /index402TargetsSql/);
  assert.equal(INDEX402_PRIORITY_HOSTS_PER_RUN, 5);
  const budget = readFileSync(join(ROOT, "src/lib/observatory/budget.ts"), "utf8");
  assert.match(budget, /DAILY_BUDGET_USD = 25/);
  assert.match(runner, /purchaseOne\(/);
  const blind = readFileSync(join(ROOT, "src/lib/observatory/blind.ts"), "utf8");
  assert.match(blind, /export function publicPurchaseVisible/);
  assert.match(runner, /operatorExclusionPredicate/);
  assert.ok(operatorExclusionPredicate("e"));
});

test("selection 定数は index402_discovery", () => {
  assert.equal(INDEX402_DISCOVERY_SELECTION, "index402_discovery");
});