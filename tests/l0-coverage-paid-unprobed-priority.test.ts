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

test("CTE: 直近の settled / settle_claimed で endpoint を決め、依頼レーンは payer と依頼表 id だけ", () => {
  const cte = flat(new PgDialect().sqlToQuery(l0CoveragePaidPurchaseCteSql()).sql);
  assert.match(cte, /paid_purchase_endpoints AS/);
  assert.match(cte, /status IN \('settled', 'settle_claimed'\)/);
  assert.match(cte, /DISTINCT ON \(pu\.endpoint_id\)/);
  assert.match(cte, /request_id = ANY/);
  assert.match(cte, /btrim\(s\.payer\) <> ''/);
  assert.doesNotMatch(cte, /SELECT DISTINCT endpoint_id\s+FROM x402_l1_purchases/);
});

test("probe-runner の coverage WHERE: 依頼レーンは settled 購入がある行だけ（l0CoverageProbeWhereSql）", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  assert.match(runner, /tier === "coverage"[\s\S]*l0CoverageProbeWhereSql/);
  const cov = read("src/lib/observatory/coverage.ts");
  assert.match(cov, /l0CoverageTierSourceSql/);
  assert.doesNotMatch(cov, /l0CoverageProbeWhereSql[\s\S]*notSellerRetestRequestSourceSql/);
});

test("coverage WHERE は l0CoverageProbeWhereSql（path テンプレート除外・依頼は購入済みのみ）", () => {
  const cov = read("src/lib/observatory/coverage.ts");
  assert.match(cov, /l0CoverageProbeWhereSql[\s\S]*notPathTemplateSql/);
  assert.match(read("src/lib/observatory/probe-runner.ts"), /l0CoverageProbeWhereSql/);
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
  assert.match(runner, /sellerRetestPostBody|l0SellerRetestUnpaidHttp/);
});

test("l0-probe の POST フォールバック `{}` が残り、L1 は sellerRequestAsSent を記録する", () => {
  const l0 = read("src/lib/observatory/l0-probe.ts");
  assert.match(l0, /operatorExample \?\? paySkillsExample \?\? "\{\}"/);
  const l1 = read("src/lib/observatory/l1-runner.ts");
  assert.match(l1, /sellerRequestAsSentMeta/);
});