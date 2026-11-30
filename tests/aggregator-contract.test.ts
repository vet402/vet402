// ============================================================
// /pricing の Aggregator data contract の枠（2026-11-30・正典 A-Y・紙のみ）。
// 守るもの: 価格の数字を出さない・課金の口を作らない（BILLING_PLANS と Stripe に足さない）・
// 「SLA なし、SLO のみ」を書く・今ある項目は実在の口へ向く・公開英語の決まり。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BILLING_PLANS } from "../src/lib/billing/plans";
import {
  AGGREGATOR_CONTRACT_ITEMS,
  AGGREGATOR_CONTRACT_LEAD,
  AGGREGATOR_CONTRACT_PRICE_LABEL,
  AGGREGATOR_CONTRACT_TERMS,
  AGGREGATOR_CONTRACT_TITLE,
} from "../src/lib/pricing/aggregator-contract";

const ROOT = process.cwd();
const texts = [
  AGGREGATOR_CONTRACT_TITLE,
  AGGREGATOR_CONTRACT_LEAD,
  AGGREGATOR_CONTRACT_PRICE_LABEL,
  ...AGGREGATOR_CONTRACT_TERMS,
  ...AGGREGATOR_CONTRACT_ITEMS.flatMap((i) => [i.title, i.detail]),
];

test("価格の数字を出さず、Price on request にする", () => {
  assert.equal(AGGREGATOR_CONTRACT_PRICE_LABEL, "Price on request");
  for (const t of texts) assert.doesNotMatch(t, /\$\s?\d|\bUSD\b|\/mo\b|per month/i, t);
});

test("課金の口を作らない: BILLING_PLANS と Stripe の設定に足さない", () => {
  assert.deepEqual(Object.keys(BILLING_PLANS), ["free", "pro", "scale"]);
  const lib = readFileSync(join(ROOT, "src/lib/pricing/aggregator-contract.ts"), "utf8");
  const ui = readFileSync(join(ROOT, "src/components/site/AggregatorContract.tsx"), "utf8");
  for (const src of [lib, ui]) assert.doesNotMatch(src, /stripe|checkout|STRIPE_PRICE/i);
});

test("SLA は無く SLO だけ、測定であって保証ではない", () => {
  const terms = AGGREGATOR_CONTRACT_TERMS.join(" ");
  assert.match(terms, /No SLA\./);
  assert.match(terms, /SLO, which is a goal and not a guarantee/);
  assert.match(terms, /measures and does not guarantee/);
});

test("今ある項目は実在の口へ向き、準備中の項目はリンクを持たない", () => {
  const routeFor: Record<string, string> = {
    "/api/v1/delivery/sellers.json": "src/app/api/v1/delivery/sellers.json/route.ts",
    "/reports": "src/app/reports/page.tsx",
  };
  const cards = readFileSync(join(ROOT, "src/lib/docs/api-endpoints-data.tsx"), "utf8");
  for (const item of AGGREGATOR_CONTRACT_ITEMS) {
    if (item.status === "planned") {
      assert.equal(item.href, undefined, item.id);
      continue;
    }
    assert.ok(item.href && item.hrefLabel, item.id);
    if (item.href.startsWith("/docs/api#")) {
      const label = item.hrefLabel.split(" ");
      assert.ok(cards.includes(`path: "${label[1].replace("{purchaseId}", ":purchaseId")}"`), `${item.id}: card ${item.hrefLabel}`);
    } else {
      assert.ok(existsSync(join(ROOT, routeFor[item.href] ?? "missing")), `${item.id}: ${item.href}`);
    }
  }
  const ids = AGGREGATOR_CONTRACT_ITEMS.map((i) => i.id);
  for (const id of ["priority", "feed", "webhooks", "receipts", "evidence", "freeze", "slo"]) assert.ok(ids.includes(id), id);
});

test("/pricing に枠が出る", () => {
  const page = readFileSync(join(ROOT, "src/app/pricing/page.tsx"), "utf8");
  assert.match(page, /<AggregatorContract \/>/);
});

test("公開英語: we・em-dash・セミコロンを使わない", () => {
  for (const t of texts) {
    assert.equal(t.includes("—"), false, t);
    assert.equal(t.includes(";"), false, t);
    assert.doesNotMatch(t, /\b(we|our|us)\b/i, t);
  }
});
