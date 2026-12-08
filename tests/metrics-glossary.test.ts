// U4: one name per public metric (2026-11-29).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  METRICS_GLOSSARY,
  formatEndpointSettledRelations,
  metricNameById,
} from "@/lib/observatory/metrics-glossary";
import type { ObservatoryStats } from "@/lib/observatory/reader";

const read = (p: string) => readFileSync(p, "utf8");

test("glossary ids and names are unique", () => {
  const ids = METRICS_GLOSSARY.map((m) => m.id);
  const names = METRICS_GLOSSARY.map((m) => m.name);
  assert.equal(new Set(ids).size, ids.length, "duplicate id");
  assert.equal(new Set(names).size, names.length, "duplicate name");
});

test("endpointsSettled is not named settled on-chain in the glossary", () => {
  const e = METRICS_GLOSSARY.find((m) => m.id === "l1-endpointsSettled");
  assert.ok(e);
  assert.doesNotMatch(e.name, /settled on-chain/i);
  assert.doesNotMatch(e.name, /settled on chain/i);
});

test("formatEndpointSettledRelations uses state values and sums", () => {
  const l1 = {
    settled: 16419,
    endpointsSettled: 10141,
    endpointsSettledSellerReceipt: 9259,
    endpointsSettledIndexOnly: 882,
  } as ObservatoryStats["l1"];
  assert.equal(l1.endpointsSettledSellerReceipt + l1.endpointsSettledIndexOnly, l1.endpointsSettled);
  const sentence = formatEndpointSettledRelations(l1);
  assert.match(sentence, /16,419 settled purchases went to 10,141 endpoints/);
  assert.match(sentence, /9,259 of those endpoints are named by the seller's own settlement receipt/);
  assert.match(sentence, /Circle Gateway batch/);
});

test("settled-not-delivered ids match each page's formula", () => {
  const home = read("src/app/page.tsx");
  const ledger = read("src/components/site/HomeLedger.tsx");
  // 2026-12-08.1: 引き算（settled − delivered − inconclusiveSettled）は 202・HTTP なしを「届かなかった」に入れていた。
  // 用語集の定義（l1.settledNotDelivered）をそのまま出す。
  assert.doesNotMatch(home, /ledger\.settled - ledger\.delivered - inconclusiveSettled/);
  assert.match(home, /stats\.l1\.settledNotDelivered/);
  assert.match(home, /MetricGlossaryLink id="l1-settledResultUnseen"/);
  assert.match(home, /MetricGlossaryLink id="l1-settledNotDelivered"/);
  assert.doesNotMatch(ledger, /l1-settledNotDelivered/);
  assert.match(ledger, /l1-settledWithoutDeliveryHeld/);
  assert.match(ledger, /r\.settled - r\.delivered/);
  assert.equal(metricNameById("l1-settledNotDelivered"), "Settled, not delivered");
  assert.equal(metricNameById("l1-settledWithoutDeliveryHeld"), "Settled without delivery (incl. 4xx held)");
});

test("observatory L1 settled legend does not nest glossary links inside filter anchors", () => {
  const obs = read("src/app/observatory/page.tsx");
  const legendBlocks = [...obs.matchAll(/legendExtra=\{[\s\S]*?\n\s*\}/g)].map((m) => m[0]);
  assert.ok(legendBlocks.length >= 2);
  for (const block of legendBlocks) {
    assert.doesNotMatch(block, /<a[\s\S]*MetricGlossaryLink[\s\S]*<\/a>/);
  }
  assert.match(obs, /metricNameById\("l1-endpointsSettled"\)/);
});

test("impact §2 cites the state API as the L1 source", () => {
  const impact = read("src/app/impact/page.tsx");
  assert.match(impact, /L1 counts as reported by/);
  assert.match(impact, /\/api\/v1\/observatory\/state/);
});

test("pages that render state l1 headline numbers import metrics-glossary", () => {
  const pages = [
    "src/app/page.tsx",
    "src/components/site/HomeLedger.tsx",
    "src/app/observatory/page.tsx",
    "src/app/observatory/state/page.tsx",
    "src/app/x402/statistics/page.tsx",
    "src/app/decisions/page.tsx",
    "src/app/impact/page.tsx",
    "src/app/x402/page.tsx",
    "src/app/observatory/e/[id]/page.tsx",
  ];
  for (const p of pages) {
    const src = read(p);
    assert.match(src, /metrics-glossary|MetricGlossaryLink/, `${p} must use the metrics glossary`);
  }
});

test("observatory legend does not use settled on-chain for endpoint count", () => {
  const obs = read("src/app/observatory/page.tsx");
  assert.doesNotMatch(obs, /\[settled on-chain /);
  assert.match(obs, /l1-endpointsSettled/);
});

test("L1Ratio title uses glossary purchase names", () => {
  const figures = read("src/components/site/Figures.tsx");
  assert.match(figures, /metricNameById\("l1-settled"\)/);
  assert.doesNotMatch(figures, /settled on-chain of \$\{attempts\} paid attempts/);
});

test("metricNameById returns the canonical English name", () => {
  assert.equal(metricNameById("l1-settled"), "Settled purchases");
  assert.equal(metricNameById("l1-endpointsSettled"), "Endpoints with a settled purchase");
});