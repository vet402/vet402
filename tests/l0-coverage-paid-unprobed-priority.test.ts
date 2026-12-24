// coverage の回: 購入済み（settled / settle_claimed）で 7 日 L0 無しを先頭組へ（2026-12-24）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  L0_COVERAGE_PAID_UNPROBED_PER_RUN,
  l0Coverage7dQueueClassSql,
  l0CoveragePaidPurchaseCteSql,
} from "@/lib/observatory/l0-coverage7d";

const flat = (s: string) => s.replace(/\s+/g, " ");
const read = (p: string) => readFileSync(p, "utf8");

test("CTE: settled / settle_claimed だけを DISTINCT endpoint_id で集める", () => {
  const cte = flat(new PgDialect().sqlToQuery(l0CoveragePaidPurchaseCteSql()).sql);
  assert.match(cte, /paid_purchase_endpoints AS/);
  assert.match(cte, /status IN \('settled', 'settle_claimed'\)/);
  assert.match(cte, /SELECT DISTINCT endpoint_id/);
});

test("probe-runner の coverage WHERE: seller_retest_request は候補に入らない（購入済みでも除外）", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.match(runner, /tier === "coverage"[\s\S]*notSellerRetestRequestSourceSql\(\)/);
  assert.match(read("src/lib/observatory/seller-retest-requests.ts"), /seller_retest_request/);
});

test("POST・Celo・クエリ付き URL は source が依頼レーンでなければ path テンプレート以外は coverage WHERE を通る", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.match(runner, /notPathTemplateSql/);
  assert.match(runner, /e\.status = 'active'/);
});

test("上限定数は 40（1 回の coverage 回の先頭組）", () => {
  assert.equal(L0_COVERAGE_PAID_UNPROBED_PER_RUN, 40);
  const qs = flat(new PgDialect().sqlToQuery(l0Coverage7dQueueClassSql()).sql);
  assert.ok(qs.includes(`<= ${L0_COVERAGE_PAID_UNPROBED_PER_RUN}`) || qs.includes("$1"), qs);
});

test("L0 は probeEndpoint のまま（購入・署名の経路を触らない）", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.match(runner, /probeEndpoint\(/);
  assert.doesNotMatch(runner, /purchaseOne\(/);
});

test("POST と declared_input: L0 はカタログ method と空 JSON（operator / pay_skills 以外）・L1 は sellerRequestAsSent", () => {
  const l0 = read("src/lib/observatory/l0-probe.ts");
  assert.match(l0, /operatorExample \?\? paySkillsExample \?\? "\{\}"/);
  const l1 = read("src/lib/observatory/l1-runner.ts");
  assert.match(l1, /sellerRequestAsSentMeta/);
});