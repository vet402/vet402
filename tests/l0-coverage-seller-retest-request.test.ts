// coverage の回: 購入済み依頼レーンを L0 候補にし、購入と同じ HTTP 形で測る（2026-12-24）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  l0CoverageTierSourceSql,
  l0SellerRetestUnpaidHttp,
  SELLER_RETEST_PAYER_PLACEHOLDER,
  SELLER_RETEST_REQUEST_SOURCE,
  SELLER_RETEST_TEST_REQUESTS,
} from "@/lib/observatory/seller-retest-requests";
import { l0CoverageProbeWhereSql } from "@/lib/observatory/coverage";

const read = (p: string) => readFileSync(p, "utf8");
const flat = (s: string) => s.replace(/\s+/g, " ");

test("l0CoverageProbeWhereSql: 依頼レーンと公開データの台帳の写しは ppe がある行だけ、evm / keeta の写しは常に除外", () => {
  const sql = flat(new PgDialect().sqlToQuery(l0CoverageProbeWhereSql()).sql);
  assert.match(sql, /ppe\.endpoint_id IS NOT NULL/);
  assert.match(sql, /e\.source <>/);
  const tier = flat(new PgDialect().sqlToQuery(l0CoverageTierSourceSql()).sql);
  assert.match(tier, /ppe\.endpoint_id IS NOT NULL/);
});

test("l0SellerRetestUnpaidHttp: GET・POST 本文・クエリプレースホルダ・sendDeclaredQuery false の URL だけ", () => {
  const payer = "0xf39fd6e51aad88f6f4ce6bb6bfcb3678f9cf0c731";
  const post = SELLER_RETEST_TEST_REQUESTS[1]!;
  const httpPost = l0SellerRetestUnpaidHttp(post, payer);
  assert.equal(httpPost.method, "POST");
  assert.ok(httpPost.postBody?.includes("eth_getBlockByNumber"));
  const query = SELLER_RETEST_TEST_REQUESTS[2]!;
  const httpQuery = l0SellerRetestUnpaidHttp(query, payer);
  assert.match(httpQuery.url, /address=0xf39f/);
  assert.ok(!httpQuery.url.includes(SELLER_RETEST_PAYER_PLACEHOLDER));
  const cart = {
    id: "cart-false",
    requestedOn: "2026-12-14",
    sellerDomain: "cart.example",
    url: "https://cart.example/v1/cases",
    method: "GET" as const,
    network: "eip155:8453",
    payTo: "0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403",
    expiresOn: "2027-01-14",
    sendDeclaredQuery: false as const,
  };
  const httpCart = l0SellerRetestUnpaidHttp(cart, payer);
  assert.equal(httpCart.url, "https://cart.example/v1/cases");
  assert.equal(httpCart.url.includes("unit="), false);
});

test("probe-runner: 依頼表が無い行は skippedNoSellerRequest・支払いヘッダは付けない", () => {
  const runner = read("src/lib/observatory/probe-runner.ts");
  const l0 = read("src/lib/observatory/l0-probe.ts");
  assert.match(runner, /skippedNoSellerRequest/);
  assert.match(runner, /sellerRetestRequestById/);
  assert.doesNotMatch(l0, /payment-signature/i);
  assert.match(l0, /sellerRetestPostBody/);
});

test("公開 rollup: metrics と l0-export は L0 行の読み取りだけ seller_retest_request を外す（掲載数は従来どおり）", () => {
  const metrics = read("src/lib/observatory/metrics-rollup.ts");
  assert.match(metrics, /FROM x402_l0_probes p[\s\S]*notSellerRetestRequestSourceOnlySql/);
  assert.doesNotMatch(metrics, /FROM x402_l0_probes p[\s\S]*notSellerRetestRequestSourceSql\(\)/);
  assert.match(read("src/lib/observatory/l0-export.ts"), /notSellerRetestRequestSourceOnlySql/);
  const delivery = read("src/lib/observatory/delivery-by-protocol.ts");
  assert.match(delivery, /listings = async/);
  assert.doesNotMatch(delivery, /listings[\s\S]*notSellerRetestRequestSourceSql/);
});

test("l0CoverageTierSourceSql: evm / keeta の写しは無条件で除外、依頼レーンと台帳の写しは ppe で通す", () => {
  const body = read("src/lib/observatory/seller-retest-requests.ts");
  const start = body.indexOf("export function l0CoverageTierSourceSql");
  const rest = body.slice(start + 1);
  const nextExport = rest.search(/\nexport function /);
  const fn = body.slice(start, start + 1 + (nextExport < 0 ? rest.length : nextExport));
  assert.match(fn, /EVM_LANE_ENDPOINT_SOURCE/);
  assert.match(fn, /KEETA_LANE_ENDPOINT_SOURCE/);
  assert.match(fn, /DELIVERY_LEDGER_ENDPOINT_SOURCE/);
  assert.match(fn, /ppe\.endpoint_id IS NOT NULL/);
  // 台帳の写しは OR ppe の括弧の中だけ（2026-12-29）。evm / keeta は括弧の外に残す。
  const q = new PgDialect().sqlToQuery(l0CoverageTierSourceSql());
  const shaped = flat(q.sql).replace(/\$(\d+)/g, (_, n) => `'${String(q.params[Number(n) - 1])}'`);
  assert.equal(
    shaped,
    "e.source <> 'vet402_evm_lane' AND e.source <> 'vet402_keeta_lane' AND ((e.source <> 'seller_retest_request' AND e.source <> 'vet402_delivery_ledger') OR ppe.endpoint_id IS NOT NULL)",
  );
});

test("c1 の層は従来どおり seller_retest_request を除外", () => {
  const cov = read("src/lib/observatory/coverage.ts");
  assert.match(cov, /l0ProbeTierWhere[\s\S]*notSellerRetestRequestSourceSql/);
  assert.equal(SELLER_RETEST_REQUEST_SOURCE, "seller_retest_request");
});