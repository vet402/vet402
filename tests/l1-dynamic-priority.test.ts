// ============================================================
// L1 の動的な優先（2026-12-09・src/lib/observatory/l1-priority.ts）の純関数の試験。
//
// 1. payers ≥ 閾値・実績のある売り手・1 回 ≤ $0.05 の出品が、payers の多い順に上位 N 本まで優先になる。
// 2. 固定 4 ホストは payers 0（2026-12-09 の tavily）でも優先のまま（堀の時系列を切らない）。
// 3. 実績のない売り手・高い出品・閾値未満・買わない形の出品は優先にならない。
// 4. 被害の上限: 動的な優先が 1 日に使える額は 10 本 × 50000 単位（$0.5）を超えない。
// SQL と同じ入力で同じ答えになることは tests/l1-dynamic-priority.pg.test.ts が固定する。
//
// Run: npx tsx --test tests/l1-dynamic-priority.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS,
  DYNAMIC_PRIORITY_MAX_PRICE_UNITS,
  DYNAMIC_PRIORITY_MIN_PAYERS_30D,
  DYNAMIC_PRIORITY_TOP_N,
  PRIORITY_SELLER_HOSTS,
  isPriorityResourceKey,
  selectDynamicPriorityIds,
  type DynamicPriorityEndpoint,
  type DynamicPriorityPurchase,
} from "@/lib/observatory/l1-priority";
import { PRIORITY_SWEEP_WINDOW_DAYS, sweepWindowDaysFor } from "@/lib/observatory/l1-runner";

const ep = (id: string, key: string, payers: number | null, over: Partial<DynamicPriorityEndpoint> = {}): DynamicPriorityEndpoint => ({
  id,
  resourceKey: key,
  resourceUrl: `https://${key}`,
  status: "active",
  payTo: `0x${id.padStart(40, "0")}`,
  priceAmount: "1000",
  priceAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payers30d: payers,
  ...over,
});
const delivered = (endpointId: string, payTo: string | null = null): DynamicPriorityPurchase => ({
  endpointId,
  payTo,
  status: "settled",
  httpStatusPaid: 200,
  payloadNonEmpty: true,
});

test("定数: 閾値 100・上位 10 本・1 回 50000 単位・1 日の上限 $0.5（2026-12-09 の要件）", () => {
  assert.equal(DYNAMIC_PRIORITY_MIN_PAYERS_30D, 100);
  assert.equal(DYNAMIC_PRIORITY_TOP_N, 10);
  assert.equal(DYNAMIC_PRIORITY_MAX_PRICE_UNITS, 50_000n);
  assert.equal(DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS, 500_000n, "10 本 × $0.05 = $0.5（USDC 6 桁）");
  assert.equal(PRIORITY_SWEEP_WINDOW_DAYS, 1, "優先は 1 日に 1 回まで——上限の掛け算の前提");
});

test("1: payers ≥ 100 の実績ある売り手の出品が優先（窓 1 日）になり、payers の多い順に上位 10 本まで", () => {
  const eps: DynamicPriorityEndpoint[] = [];
  const buys: DynamicPriorityPurchase[] = [];
  for (let i = 0; i < 14; i++) {
    const id = `a${String(i).padStart(2, "0")}`;
    eps.push(ep(id, `seller${i}.example/q`, 1000 - i * 10));
    // 同じホストの別の出品で届いた行（実績はホスト単位）
    eps.push(ep(`p${String(i).padStart(2, "0")}`, `seller${i}.example/proof`, 1));
    buys.push(delivered(`p${String(i).padStart(2, "0")}`));
  }
  const picked = selectDynamicPriorityIds(eps, buys);
  assert.deepEqual(picked, Array.from({ length: 10 }, (_, i) => `a${String(i).padStart(2, "0")}`));
  for (const id of picked) {
    assert.equal(sweepWindowDaysFor({ isPriority: true, isMature: true }), 1, id);
  }
});

test("1b: 実績は payTo の一致でも数える（ホストが違っても同じ受取先）", () => {
  const payTo = "0x" + "Ab".repeat(20);
  const eps = [ep("t1", "new-host.example/x", 500, { payTo }), ep("t2", "old-host.example/y", 1, { payTo: payTo.toLowerCase() })];
  assert.deepEqual(selectDynamicPriorityIds(eps, [delivered("t2", payTo.toLowerCase())]), ["t1"]);
});

test("2: 固定 4 ホストは payers 0 でも優先のまま。動的な枠は使わない（上に足す）", () => {
  assert.equal(isPriorityResourceKey("x402.tavily.com/search"), true);
  assert.equal(PRIORITY_SELLER_HOSTS.length, 4);
  const eps = [
    ep("f1", "x402.tavily.com/search", 0),
    ep("f2", "api.exa.ai/search", 5000),
    ep("d1", "s.example/a", 200),
    ep("d0", "s.example/proof", 1),
  ];
  const picked = selectDynamicPriorityIds(eps, [delivered("d0"), delivered("f2")]);
  assert.deepEqual(picked, ["d1"], "固定ホストの出品は動的な上位 N 本に数えない");
});

test("3: 実績のない売り手・高い出品・閾値未満・買わない形・届いていない行は優先にならない", () => {
  const eps = [
    ep("u1", "unproven.example/send-token", 10057), // 実績なし
    ep("x1", "pricey.example/a", 9000, { priceAmount: "50001" }),
    ep("x0", "pricey.example/proof", 1),
    ep("y1", "under.example/a", 99),
    ep("y0", "under.example/proof", 1),
    ep("z1", "tmpl.example/chain/:address", 500),
    ep("z0", "tmpl.example/proof", 1),
    ep("h1", "plain.example/a", 500, { resourceUrl: "http://plain.example/a" }),
    ep("h0", "plain.example/proof", 1),
    ep("i1", "gone.example/a", 500, { status: "inactive" }),
    ep("i0", "gone.example/proof", 1),
    ep("n1", "nopay.example/a", 500, { payTo: null }),
    ep("n0", "nopay.example/proof", 1),
    ep("q1", "badprice.example/a", 500, { priceAmount: "0.05" }),
    ep("q0", "badprice.example/proof", 1),
    ep("r1", "failed.example/a", 500),
    ep("r0", "failed.example/proof", 1),
    ep("ok", "pricey.example/b", 300, { priceAmount: "50000" }), // ちょうど上限は入る
  ];
  const buys: DynamicPriorityPurchase[] = ["x0", "y0", "z0", "h0", "i0", "n0", "q0"].map((id) => delivered(id));
  buys.push({ endpointId: "r0", payTo: null, status: "settled", httpStatusPaid: 500, payloadNonEmpty: true });
  buys.push({ endpointId: "r0", payTo: null, status: "settled", httpStatusPaid: 202, payloadNonEmpty: true });
  buys.push({ endpointId: "r0", payTo: null, status: "settled", httpStatusPaid: 200, payloadNonEmpty: false });
  buys.push({ endpointId: "r0", payTo: null, status: "settle_failed", httpStatusPaid: 200, payloadNonEmpty: true });
  assert.deepEqual(selectDynamicPriorityIds(eps, buys), ["ok"]);
});

test("4: 被害の上限——全員が実績を持ち payers を水増ししても、選ばれる額の合計は 1 日 $0.5 以下", () => {
  const eps: DynamicPriorityEndpoint[] = [];
  const buys: DynamicPriorityPurchase[] = [];
  for (let i = 0; i < 200; i++) {
    const price = String(Number(DYNAMIC_PRIORITY_MAX_PRICE_UNITS) - (i % 7));
    eps.push(ep(`w${String(i).padStart(3, "0")}`, `wash${i}.example/x`, 100 + i * 37, { priceAmount: price }));
    eps.push(ep(`v${String(i).padStart(3, "0")}`, `wash${i}.example/proof`, 1));
    buys.push(delivered(`v${String(i).padStart(3, "0")}`));
  }
  const picked = selectDynamicPriorityIds(eps, buys);
  assert.equal(picked.length, DYNAMIC_PRIORITY_TOP_N);
  const byId = new Map(eps.map((e) => [e.id, e]));
  const total = picked.reduce((s, id) => s + BigInt(byId.get(id)!.priceAmount!), 0n);
  // 優先の窓は 1 日なので、1 本は 1 日に 1 回まで。
  assert.ok(total * BigInt(PRIORITY_SWEEP_WINDOW_DAYS) <= DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS, `total=${total}`);
});

test("公開文: 方法論と FAQ が動的な優先の本数・閾値・上限を書き、1 日の合計額は書かない（2026-12-09）", async () => {
  const { readFileSync } = await import("node:fs");
  const m = readFileSync("src/app/observatory/methodology/page.tsx", "utf8");
  assert.match(m, /DYNAMIC_PRIORITY_TOP_N/);
  assert.match(m, /DYNAMIC_PRIORITY_MIN_PAYERS_30D/);
  assert.match(m, /DYNAMIC_PRIORITY_MAX_PRICE_UNITS/);
  assert.match(m, /so that their series is not cut/);
  assert.match(m, /A seller can inflate\s+its own payer count/);
  assert.doesNotMatch(m, /DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS|\$0\.5\b|0\.50 per day/, "日中の入れ替わりで超えうる 1 日の合計は書かない");
  const faq = readFileSync("src/components/site/faq-data.ts", "utf8");
  assert.ok(faq.includes(`plus up to ${DYNAMIC_PRIORITY_TOP_N} high-demand listings`), "FAQ の本数は定数と同じ");
});

test("dynamic priority: only 6-decimal USDC assets count (2026-12-09 audit)", () => {
  const payTo = "0x" + "ab".repeat(20);
  const eps = [
    ep("u1", "a.example/x", 500, { payTo }),
    ep("u2", "b.example/x", 400, { payTo, priceAsset: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }),
    ep("u3", "c.example/x", 300, { payTo, priceAsset: null }),
    ep("u4", "d.example/x", 200, { payTo, priceAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }),
  ];
  const got = selectDynamicPriorityIds(eps, [delivered("u1", payTo)]);
  assert.deepEqual(got, ["u1", "u4"]);
});
