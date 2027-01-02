// pay_to_hosts: 非 DB（T3–T6）と変異の確かめ
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickCheckBatchAnswerFields } from "@/lib/api/check-batch-handler";
import {
  PAYTO_HOSTS_RETRY_MS,
  ensurePayToHostsTable,
  listingPayToFromCheckAnswer,
  payToHostsFor,
  payToHostsRefreshInflightForTest,
  resetPayToHostsCacheForTest,
  seedPayToHostsCacheForTest,
  setPayToHostsClockForTest,
  setPayToHostsLoaderForTest,
  withPayToHostsOnCheckSeller,
} from "@/lib/observatory/payto-hosts";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";

const PAYTO = "0x1111111111111111111111111111111111111111";
const fakeDb = {} as Parameters<typeof ensurePayToHostsTable>[0];

function baseCheck(over: Partial<CheckSellerOutput> = {}): CheckSellerOutput {
  return {
    canonical_url: "https://h.example/p",
    method: "GET",
    not_in_catalog: false,
    recommendation: "ALLOW",
    reason_codes: [],
    reasons: [],
    delivery: null,
    l0_status: null,
    refunds: null,
    freshness: null,
    l1_purchases: [],
    same_host_listings: [],
    same_resource_listings: [],
    related_listings: [],
    listing_sources: [],
    note: null,
    record_url: null,
    diagnose_url: null,
    method_url: "https://vet402.com/docs/mcp",
    as_of: "2026-12-01T00:00:00.000Z",
    truncated: false,
    next_action: null,
    rules_version: "2026-11-30.1",
    alternatives: [],
    inputShapeHash: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    spending_halted: null,
    verified_terms: {
      pay_to: PAYTO,
      amount: "1000",
      decimals: 6,
      asset: "0xa",
      network: "eip155:8453",
      scheme: "exact",
      purchase_id: "eip155:8453:0x01",
      protocol: "x402",
      verified_at: "2026-12-01T00:00:00.000Z",
    },
    ...over,
  } as CheckSellerOutput;
}

test("T3: 表が無い・遅い集計でも欄を出さず、呼び出しは速い", async (t) => {
  resetPayToHostsCacheForTest();
  t.after(() => resetPayToHostsCacheForTest());
  let started = 0;
  setPayToHostsLoaderForTest(async () => {
    started++;
    await new Promise((r) => setTimeout(r, 500));
    return { as_of: new Date().toISOString(), hostsByPayTo: new Map([[PAYTO, 2]]) };
  });
  const t0 = performance.now();
  const out = withPayToHostsOnCheckSeller(baseCheck());
  assert.equal("pay_to_hosts" in out, false);
  assert.ok(performance.now() - t0 < 100);
  ensurePayToHostsTable(fakeDb);
  assert.equal(started, 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal("pay_to_hosts" in withPayToHostsOnCheckSeller(baseCheck()), false);
});

test("T3: 1 host だけの受取先は欄なし", () => {
  resetPayToHostsCacheForTest();
  seedPayToHostsCacheForTest({ as_of: "2026-12-01T00:00:00.000Z", hostsByPayTo: new Map() }, 0);
  assert.equal(withPayToHostsOnCheckSeller(baseCheck()).pay_to_hosts, undefined);
});

test("T4: 同時 20 回でも集計は 1 本", async (t) => {
  resetPayToHostsCacheForTest();
  t.after(() => resetPayToHostsCacheForTest());
  let loads = 0;
  setPayToHostsLoaderForTest(async () => {
    loads++;
    await new Promise((r) => setTimeout(r, 30));
    return { as_of: new Date().toISOString(), hostsByPayTo: new Map([[PAYTO, 2]]) };
  });
  await Promise.all(Array.from({ length: 20 }, async () => ensurePayToHostsTable(fakeDb)));
  await payToHostsRefreshInflightForTest();
  assert.equal(loads, 1);
});

test("T4: 失敗のあと 5 分は再試行しない", async (t) => {
  resetPayToHostsCacheForTest();
  t.after(() => resetPayToHostsCacheForTest());
  let t0 = 1_000_000;
  setPayToHostsClockForTest(() => t0);
  let loads = 0;
  setPayToHostsLoaderForTest(async () => {
    loads++;
    throw new Error("fail");
  });
  ensurePayToHostsTable(fakeDb);
  await payToHostsRefreshInflightForTest();
  assert.equal(loads, 1);
  t0 += PAYTO_HOSTS_RETRY_MS - 1;
  ensurePayToHostsTable(fakeDb);
  assert.equal(loads, 1);
  t0 += 2;
  ensurePayToHostsTable(fakeDb);
  await payToHostsRefreshInflightForTest();
  assert.equal(loads, 2);
});

test("T5: 欄の有無で recommendation・reason_codes・rules_version は同じ", () => {
  resetPayToHostsCacheForTest();
  seedPayToHostsCacheForTest({ as_of: "2026-12-01T00:00:00.000Z", hostsByPayTo: new Map([[PAYTO, 2]]) }, 0);
  const plain = baseCheck();
  const rich = withPayToHostsOnCheckSeller(plain);
  assert.equal(plain.recommendation, rich.recommendation);
  assert.deepEqual(plain.reason_codes, rich.reason_codes);
  assert.equal(plain.rules_version, rich.rules_version);
  assert.equal(plain.canonical_url, rich.canonical_url);
});

test("T6: batch は欄を写す。presign・decision の応答組み立てに pay_to_hosts を足していない", () => {
  const fields = pickCheckBatchAnswerFields({
    pay_to_hosts: { hosts: 2, as_of: "2026-12-01T00:00:00.000Z" },
    recommendation: "ALLOW",
  });
  assert.deepEqual(fields.pay_to_hosts, { hosts: 2, as_of: "2026-12-01T00:00:00.000Z" });
  const presign = readFileSync("src/lib/api/presign-handler.ts", "utf8");
  const decision = readFileSync("src/app/api/v1/resources/[resourceId]/decision/route.ts", "utf8");
  assert.equal(/\bpay_to_hosts\b/.test(presign), false);
  assert.equal(/\bpay_to_hosts\b/.test(decision), false);
});

test("T7: checkSellerOutput に optional pay_to_hosts がある", () => {
  const shape = checkSellerOutput.shape;
  assert.ok("pay_to_hosts" in shape);
  assert.ok(shape.pay_to_hosts.isOptional());
  const hosts = shape.pay_to_hosts.unwrap().shape.hosts;
  assert.ok(hosts);
});

test("listingPayToFromCheckAnswer: listed_terms を verified_terms より先に", () => {
  assert.equal(
    listingPayToFromCheckAnswer({
      not_in_catalog: false,
      verified_terms: {
        pay_to: "0xaaa",
        amount: "1",
        decimals: 6,
        asset: "0x",
        network: "base",
        scheme: "exact",
        purchase_id: null,
        protocol: "x402",
        verified_at: "2026-12-01T00:00:00.000Z",
      },
      listed_terms: { about: "", network: "base", asset: null, amount: null, pay_to: "0xbbb" },
    }),
    "0xbbb",
  );
});

test("変異: >=2 を >=1 にすると T1 相当の lookup が壊れる", () => {
  resetPayToHostsCacheForTest();
  seedPayToHostsCacheForTest({ as_of: "t", hostsByPayTo: new Map([[PAYTO, 1]]) }, 0);
  assert.equal(payToHostsFor(PAYTO), null);
});

test("変異: EVM キーは小文字で引ける（大文字の問い合わせ）", () => {
  resetPayToHostsCacheForTest();
  const upper = PAYTO.toUpperCase();
  seedPayToHostsCacheForTest({ as_of: "t", hostsByPayTo: new Map([[PAYTO, 2]]) }, 0);
  assert.equal(payToHostsFor(upper)?.hosts, 2);
});

test("控えの側の例外で check を落とさない", (t) => {
  resetPayToHostsCacheForTest();
  t.after(() => resetPayToHostsCacheForTest());
  setPayToHostsClockForTest(() => {
    throw new Error("clock");
  });
  const plain = baseCheck();
  const out = withPayToHostsOnCheckSeller(plain);
  assert.deepEqual(out, plain);
});
