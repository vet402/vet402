import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { DeliveryResultsBody } from "@/components/site/DeliveryResultsBody";
import {
  buildDeliveryResults,
  deliveredPredicate,
  deliveryResultsApiBody,
  deliveryResultsHostAggregateSql,
  deliveryResultsWindowClause,
  formatDeliveryRatePct,
  notDeliveryLedgerPurchaseSql,
  publicPurchaseVisible,
  readDeliveryResults,
  renderDeliveryResultsMarkdown,
} from "@/lib/delivery/delivery-results";
import { deliveryResultsPeriod, utcMondayStart } from "@/lib/delivery/delivery-results-window";
import {
  DELIVERY_RESULTS_DESCRIPTION,
  DELIVERY_RESULTS_LEAD,
  DELIVERY_RESULTS_PATH,
  DELIVERY_RESULTS_TITLE,
  DELIVERY_RESULTS_UNREAD,
} from "@/lib/delivery/delivery-results-copy";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { DELIVERY_RESULTS_LATENCY_MS_NOTE } from "@/lib/delivery/delivery-results-metrics";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const period = deliveryResultsPeriod(new Date("2026-12-31T12:00:00.000Z"));
const metrics = {
  paid_latency_median_ms: 400,
  paid_latency_sample_count: 20,
  l2_schema_match_count: 12,
  l2_schema_compared_count: 15,
  last_purchase_at: "2026-12-20T12:00:00.000Z",
};
const sampleHosts = [
  { host: "high.example", paid_attempts: 25, delivered: 20, result_unseen: 0, inconclusive: 0, awaiting_reread: 0, chains: ["eip155:8453"], ...metrics },
  { host: "edge.example", paid_attempts: 20, delivered: 16, result_unseen: 0, inconclusive: 0, awaiting_reread: 0, chains: ["eip155:8453"], ...metrics, paid_latency_median_ms: 800 },
  { host: "low.example", paid_attempts: 5000, delivered: 3999, result_unseen: 0, inconclusive: 0, awaiting_reread: 0, chains: ["eip155:8453", "eip155:10"], ...metrics, paid_latency_median_ms: null, paid_latency_sample_count: 0 },
  { host: "zero.example", paid_attempts: 30, delivered: 0, result_unseen: 0, inconclusive: 0, awaiting_reread: 0, chains: ["eip155:8453"], ...metrics, paid_latency_median_ms: null, paid_latency_sample_count: 0 },
  { host: "small.example", paid_attempts: 19, delivered: 19, result_unseen: 0, inconclusive: 0, awaiting_reread: 0, chains: ["eip155:8453"], ...metrics },
  {
    host: "nolat.example",
    paid_attempts: 20,
    delivered: 20,
    result_unseen: 0,
    inconclusive: 0,
    awaiting_reread: 0,
    chains: ["eip155:8453"],
    ...metrics,
    paid_latency_median_ms: null,
    paid_latency_sample_count: 0,
  },
];
const overall = {
  paid_attempts: 5094,
  delivered: 4054,
  result_unseen: 0,
  inconclusive: 0,
  awaiting_reread: 0,
  seller_host_count: 5,
  hosts_below: 1,
  below_paid: 19,
  below_delivered: 19,
};
const record = buildDeliveryResults(overall, sampleHosts, "2026-12-31T12:00:00.000Z", period);
const html = renderToStaticMarkup(createElement(DeliveryResultsBody, { data: record })).replaceAll("&#x27;", "'");
const md = renderDeliveryResultsMarkdown(record);

test("window ends on the most recent Monday 00:00 UTC and spans 30 days", () => {
  assert.equal(period.periodEnd, "2026-12-28T00:00:00.000Z");
  assert.equal(period.periodStart, "2026-11-28T00:00:00.000Z");
  assert.equal(utcMondayStart(new Date("2026-12-28T00:00:00.000Z")).toISOString(), "2026-12-28T00:00:00.000Z");
  const clause = deliveryResultsWindowClause(period);
  assert.match(clause, />= '2026-11-28T00:00:00.000Z'/);
  assert.match(clause, /< '2026-12-28T00:00:00.000Z'/);
});

test("page, Markdown and JSON carry the same numbers", () => {
  const api = deliveryResultsApiBody(record);
  assert.equal(api.paid_attempts, 5094);
  assert.equal(api.delivered, 4054);
  // 再配布してよい条件と出典の書き方を、公開の JSON が自分で言う。
  assert.equal(api.license, "CC-BY-4.0");
  assert.equal(api.license_url, "https://creativecommons.org/licenses/by/4.0/");
  assert.equal(api.cite, "vet402, https://vet402.com/delivery/results");
  assert.equal(api.delivery_rate_pct, deliveredRates({ attempts: 5094, delivered: 4054, inconclusive: 0, awaitingReread: 0, settledResultUnseen: 0 }).deliveredOfAttemptsPct);
  assert.equal(api.hosts.length, 3);
  assert.equal(api.hosts[0]!.host, "nolat.example");
  assert.equal(api.hosts[1]!.host, "high.example");
  assert.equal(api.hosts[2]!.host, "edge.example"); // 80% ちょうどは入る
  // 79.98% は 80.0% に丸まるが、名前は出さない
  assert.deepEqual(api.hosts_below_named_rate, { host_count: 2, paid_attempts: 5030, delivered: 3999 });
  assert.equal(api.named_min_rate_pct, 80);
  assert.deepEqual(api.hosts_below_threshold, { host_count: 1, paid_attempts: 19, delivered: 19 });
  for (const h of api.hosts) {
    assert.ok(md.includes(`| ${h.host} | ${h.paid_attempts} | ${h.delivered} | ${formatDeliveryRatePct(h.delivery_rate_pct)}`));
    const latencyMedian = h.host === "edge.example" ? 800 : h.host === "nolat.example" ? null : 400;
    const latencySamples = h.host === "nolat.example" ? 0 : 20;
    assert.equal(h.paid_latency_median_ms, latencyMedian);
    assert.equal(h.paid_latency_sample_count, latencySamples);
    assert.equal(h.l2_schema_match_count, 12);
    assert.equal(h.l2_schema_compared_count, 15);
    assert.equal(h.last_purchase_at, "2026-12-20T12:00:00.000Z");
    assert.ok(html.includes(h.host));
    if (latencyMedian !== null) assert.ok(html.includes(String(latencyMedian)));
  }
  const nolat = api.hosts.find((h) => h.host === "nolat.example");
  assert.ok(nolat);
  assert.equal(nolat!.paid_latency_median_ms, null);
  assert.equal(nolat!.paid_latency_sample_count, 0);
  assert.ok(
    md.includes(`| nolat.example | 20 | 20 | ${formatDeliveryRatePct(nolat!.delivery_rate_pct)} | - | 0 |`),
  );
  assert.ok(html.includes("nolat.example"));
  assert.equal(html.includes(">null<"), false);
  assert.ok(md.includes(DELIVERY_RESULTS_LATENCY_MS_NOTE));
  assert.ok(html.includes(DELIVERY_RESULTS_LATENCY_MS_NOTE));
  for (const hidden of ["zero.example", "low.example", "small.example"]) {
    for (const text of [md, html, JSON.stringify(api)]) assert.ok(!text.includes(hidden), hidden);
  }
});

test("the query uses the public population and delivery predicates", () => {
  const q = new PgDialect().sqlToQuery(deliveryResultsHostAggregateSql(period)).sql;
  assert.match(q, /pu\.blind_until IS NULL OR pu\.blind_until <= now\(\)/);
  assert.match(q, /vet402_delivery_ledger/);
  assert.ok(q.includes(deliveredPredicate("pu")));
  assert.ok(q.includes(publicPurchaseVisible("pu")));
  assert.ok(q.includes(notDeliveryLedgerPurchaseSql("pu")));
});

test("page, Markdown and API read through one cached function", () => {
  for (const f of ["src/app/delivery/results/page.tsx", "src/app/delivery/results.md/route.ts"]) {
    assert.match(read(f), /getDeliveryResultsCached\(\)/, f);
  }
  assert.match(read("src/lib/observatory/cached-reads.ts"), /readDeliveryResults/);
  assert.match(read("src/app/api/v1/delivery/results.json/route.ts"), /deliveryResultsApiBody\(await readDeliveryResults\(\)\)/);
});

test("public words: no we, em dash, semicolon, ', not ', guarantee, insurance or only/every/always/never/daily/all as absolutes", () => {
  const text = [
    md,
    html
      .replace(/<[^>]+>/g, " ")
      .replace(/&[#\w]+;/g, " "),
    DELIVERY_RESULTS_LEAD,
    DELIVERY_RESULTS_DESCRIPTION,
    DELIVERY_RESULTS_TITLE,
    DELIVERY_RESULTS_UNREAD,
    record.below_threshold_note,
    record.hosts_not_named_reason,
  ].join("\n");
  assert.doesNotMatch(text, /\b(we|our|us|guarantee\w*|insurance)\b|—|;|, not /i);
  assert.doesNotMatch(text, /\b(only|every|always|never|daily)\b/i);
  assert.doesNotMatch(text, /\ball\b/i);
});

test("GET /api/v1/delivery/results.json without a database is 503 with no numbers", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/api/v1/delivery/results.json/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/delivery/results.json"));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "observatory_unavailable" });
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test("no database: read throws and Markdown shows no digit", async () => {
  await assert.rejects(readDeliveryResults(null), /not configured/);
  const unread = renderDeliveryResultsMarkdown(null).replace(/https?:\/\/\S+/g, "").replaceAll("vet402", "").replaceAll("x402", "");
  assert.doesNotMatch(unread, /\d/);
});

test("surface links include the page and API next to the delivery feed", () => {
  assert.ok(read("src/app/sitemap.ts").includes("/delivery/results`"));
  for (const u of [DELIVERY_RESULTS_PATH, `${DELIVERY_RESULTS_PATH}.md`, "/api/v1/delivery/results.json"]) {
    assert.ok(read("public/llms.txt").includes(u), u);
  }
});

test("the floor for naming a host uses the denominator of the shown rate", () => {
  const row = {
    host: "unseen.example",
    paid_attempts: 22,
    delivered: 16,
    result_unseen: 2,
    inconclusive: 0,
    awaiting_reread: 0,
    chains: ["eip155:8453"],
    ...metrics,
  };
  const one = (r: typeof row) => buildDeliveryResults({ ...overall, result_unseen: r.result_unseen }, [r], "2026-12-31T12:00:00.000Z", period);
  // 16 / (22 - 2) = 80.0%
  assert.deepEqual(one(row).hosts.map((h) => [h.host, h.delivery_rate_pct, h.result_unseen]), [["unseen.example", 80, 2]]);
  assert.equal(one({ ...row, result_unseen: 1 }).hosts.length, 0);
  assert.equal(one({ ...row, delivered: 0, result_unseen: 22 }).hosts.length, 0);
  assert.match(renderDeliveryResultsMarkdown(one(row)), /could not see: 2 in this period/);
});
