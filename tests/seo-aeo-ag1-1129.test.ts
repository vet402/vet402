// 2026-11-29 依頼 AG1: FAQPage, ledger dates, curl examples on AEO pages.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chainSlugFaq,
  chainsHubFaq,
  faqPageJsonLd,
  sellerReputationApiFaq,
  statisticsFaq,
  trustScoreFaq,
  type AeoFaqItem,
} from "@/lib/x402/aeo-faqs";
import { guideChainBySlug } from "@/components/site/x402-guides";
import {
  AEO_CHECK_CURL_EXAMPLE_COM,
  AEO_CHECK_CURL_GEDX402,
  AEO_CHECK_RESPONSE_EXAMPLE,
} from "@/lib/x402/aeo-check-example";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { X402LedgerReadLabel } from "@/components/site/X402LedgerReadLabel";
import { safeJsonLd } from "@/lib/util/json-ld";
import { JSDOM } from "jsdom";
import { DECISION_RULES_VERSION } from "@/lib/decision/rules";
import { handleCheck } from "@/lib/api/check-handler";
import type { McpDeps } from "@/lib/mcp/tools";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const AEO_PAGES = [
  "src/app/x402/chains/page.tsx",
  "src/app/x402/chains/[slug]/page.tsx",
  "src/app/x402/statistics/page.tsx",
  "src/app/x402/trust-score/page.tsx",
  "src/app/x402/seller-reputation-api/page.tsx",
] as const;

type FaqJsonLd = {
  mainEntity: { name: string; acceptedAnswer: { text: string } }[];
};

function htmlBodyText(html: string): string {
  return new JSDOM(`<!DOCTYPE html><body>${html}</body>`).window.document.body.textContent ?? "";
}

function renderAeoFaqBody(faq: readonly AeoFaqItem[]): string {
  return renderToStaticMarkup(createElement(AeoFaqBlock, { faq, sectionNo: 9 }));
}

function parseAeoFaqJsonLd(faq: readonly AeoFaqItem[]): FaqJsonLd {
  return JSON.parse(safeJsonLd(faqPageJsonLd(faq))) as FaqJsonLd;
}

function assertFaqBodyMatchesJsonLd(name: string, faq: readonly AeoFaqItem[]) {
  const bodyText = htmlBodyText(renderAeoFaqBody(faq));
  const json = parseAeoFaqJsonLd(faq);
  assert.equal(json.mainEntity.length, faq.length, `${name}: JSON-LD length`);
  for (let i = 0; i < faq.length; i++) {
    assert.equal(json.mainEntity[i].name, faq[i].question);
    assert.equal(json.mainEntity[i].acceptedAnswer.text, faq[i].answer);
  }
  for (const row of json.mainEntity) {
    assert.ok(bodyText.includes(row.name), `${name}: question missing in body: ${row.name}`);
    assert.ok(bodyText.includes(row.acceptedAnswer.text), `${name}: answer missing in body`);
  }
}

function renderLedgerReadLabel(readAt: string): string {
  return renderToStaticMarkup(createElement(X402LedgerReadLabel, { readAt }));
}

function curlExampleUrl(curl: string): string {
  const m = curl.match(/\/api\/v1\/check\?url=([^"]+)/);
  assert.ok(m, curl);
  return decodeURIComponent(m![1]);
}

function fakeCheckDeps(): McpDeps {
  const NOW = new Date("2026-11-29T00:00:00.000Z");
  return {
    now: () => NOW,
    resolve: (async () => ({ resource: null, endpoints: [] })) as unknown as McpDeps["resolve"],
    decide: (async () => null) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

test("AEO pages emit FAQPage JSON-LD and body Questions", () => {
  for (const file of AEO_PAGES) {
    const src = read(file);
    assert.match(src, /"@type": "FAQPage"|faqPageJsonLd/, `${file}: missing FAQPage JSON-LD`);
    assert.match(src, /AeoFaqBlock/, `${file}: FAQ not in body`);
  }
});

test("FAQ builders cover search phrases", () => {
  const hub = chainsHubFaq(true, "2026-11-29T00:00:00.000Z");
  assert.ok(hub.some((q) => q.question.includes("x402 settlements by chain")));
  assert.ok(hub.some((q) => q.question.includes("Which chains does vet402 buy")));
  const base = guideChainBySlug("base");
  assert.ok(base);
  const slugFaq = chainSlugFaq(base!, undefined, true, "2026-11-29T00:00:00.000Z");
  assert.ok(slugFaq.some((q) => q.question.includes("Base")));
  const stats = statisticsFaq(
    true,
    "2026-11-29T00:00:00.000Z",
    { l1: { attempts: 1, settled: 1, delivered: 1 } },
  );
  assert.ok(stats.some((q) => q.question.includes("x402 statistics")));
  assert.ok(trustScoreFaq().some((q) => /trust score/i.test(q.question)));
  assert.ok(sellerReputationApiFaq().some((q) => /seller reputation API/i.test(q.question)));
});

test("JSON-LD mainEntity matches FAQ items", () => {
  const faq = trustScoreFaq();
  const json = faqPageJsonLd(faq) as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
  assert.equal(json.mainEntity.length, faq.length);
  for (let i = 0; i < faq.length; i++) {
    assert.equal(json.mainEntity[i].name, faq[i].question);
    assert.equal(json.mainEntity[i].acceptedAnswer.text, faq[i].answer);
  }
});

test("rendered FAQ body includes every JSON-LD question and answer", () => {
  const base = guideChainBySlug("base");
  const tempo = guideChainBySlug("tempo");
  assert.ok(base && tempo);
  const suites: { name: string; faq: AeoFaqItem[] }[] = [
    { name: "chains hub", faq: chainsHubFaq(true, "2026-11-29T12:00:00.000Z") },
    { name: "base chain", faq: chainSlugFaq(base, undefined, true, "2026-11-29T12:00:00.000Z") },
    { name: "tempo chain", faq: chainSlugFaq(tempo, undefined, true, "2026-11-29T12:00:00.000Z") },
    {
      name: "statistics",
      faq: statisticsFaq(true, "2026-11-29T12:00:00.000Z", { l1: { attempts: 2, settled: 1, delivered: 1 } }),
    },
    { name: "trust score", faq: trustScoreFaq() },
    { name: "seller reputation", faq: sellerReputationApiFaq() },
  ];
  for (const { name, faq } of suites) {
    assertFaqBodyMatchesJsonLd(name, faq);
  }
});

test("FAQ parity check fails when AeoFaqBlock is omitted (JSON-LD alone is not enough)", () => {
  const faq = trustScoreFaq();
  const json = parseAeoFaqJsonLd(faq);
  const jsonLdOnlyHtml = renderToStaticMarkup(
    createElement("script", {
      type: "application/ld+json",
      dangerouslySetInnerHTML: { __html: safeJsonLd(faqPageJsonLd(faq)) },
    }),
  );
  for (const row of json.mainEntity) {
    assert.ok(jsonLdOnlyHtml.includes(row.acceptedAnswer.text), "sanity: raw HTML still embeds answers in JSON-LD");
  }
  const bodyText = htmlBodyText("");
  assert.throws(
    () => {
      for (const row of json.mainEntity) {
        assert.ok(bodyText.includes(row.acceptedAnswer.text), "answer missing in body");
      }
    },
    (err: Error) => /answer missing in body/.test(err.message),
    "body-only check must fail without AeoFaqBlock",
  );
});

test("ledger read label in the doc head follows the fake readAt", () => {
  const early = renderLedgerReadLabel("2026-01-02T03:04:05.000Z");
  const late = renderLedgerReadLabel("2026-06-15T18:30:00.000Z");
  assert.notEqual(early, late);
  assert.match(early, /2026-01-02 03:04 UTC/);
  assert.match(late, /2026-06-15 18:30 UTC/);
});

test("doc head links: State of x402 on hub and statistics, Measured chains on chain pages", () => {
  for (const file of ["src/app/x402/chains/page.tsx", "src/app/x402/statistics/page.tsx"]) {
    const src = read(file);
    assert.match(src, /href="\/observatory\/state"/, file);
    assert.match(src, /State of x402/, file);
  }
  const slug = read("src/app/x402/chains/[slug]/page.tsx");
  assert.match(slug, /href="\/x402\/chains"/);
  assert.match(slug, /Measured chains/);
});

test("doc head labels publication date separately from ledger read", () => {
  for (const file of [
    "src/app/x402/chains/page.tsx",
    "src/app/x402/statistics/page.tsx",
    "src/app/x402/trust-score/page.tsx",
    "src/app/x402/seller-reputation-api/page.tsx",
  ]) {
    const src = read(file);
    assert.match(src, /Guide published|Page published/, file);
    assert.match(src, /X402_ECONOMY_SERIES/, file);
    assert.doesNotMatch(src, /<span>\{GUIDE_UPDATED\}<\/span>/, file);
    assert.doesNotMatch(src, /<span>\{TRUST_SCORE_PUBLISHED\}<\/span>/, file);
  }
  assert.match(read("src/app/x402/statistics/page.tsx"), /stats\.readAt|readAt/);
  assert.match(read("src/app/x402/chains/page.tsx"), /stats\.readAt/);
});

test("trust-score and seller-reputation pages show curl against a real check route", () => {
  assert.ok(existsSync("src/app/api/v1/check/route.ts"));
  const trust = read("src/app/x402/trust-score/page.tsx");
  const rep = read("src/app/x402/seller-reputation-api/page.tsx");
  assert.match(trust, /AEO_CHECK_CURL_GEDX402/);
  assert.match(rep, /AEO_CHECK_CURL_EXAMPLE_COM/);
  assert.match(trust, /AEO_CHECK_RESPONSE_EXAMPLE/);
  assert.match(rep, /AEO_CHECK_RESPONSE_EXAMPLE/);
  assert.match(AEO_CHECK_CURL_GEDX402, /\/api\/v1\/check\?url=/);
  assert.match(AEO_CHECK_CURL_EXAMPLE_COM, /\/api\/v1\/check\?url=/);
  assert.match(AEO_CHECK_RESPONSE_EXAMPLE, new RegExp(DECISION_RULES_VERSION.replace(/\./g, "\\.")));
});

test("AEO curl examples pass the same url query through handleCheck without 400", async () => {
  const deps = fakeCheckDeps();
  for (const curl of [AEO_CHECK_CURL_GEDX402, AEO_CHECK_CURL_EXAMPLE_COM]) {
    const url = curlExampleUrl(curl);
    const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}`), deps);
    assert.notEqual(res.status, 400, curl);
  }
});

test("Tempo chain FAQ aligns MPP answers with MPP questions", () => {
  const tempo = guideChainBySlug("tempo");
  assert.ok(tempo);
  const faq = chainSlugFaq(tempo, undefined, true, "2026-11-29T00:00:00.000Z");
  const buy = faq.find((q) => q.question.includes("Tempo"));
  assert.ok(buy);
  assert.match(buy!.question, /agent payments/i);
  assert.match(buy!.answer, /MPP/);
  assert.doesNotMatch(buy!.question, /buy x402/i);
  const tie = faq.find((q) => q.question.includes("MPP settlements"));
  assert.ok(tie);
});

test("trust score FAQ names deprecated score routes still served during migration", () => {
  const faq = trustScoreFaq();
  const publish = faq.find((q) => /deprecated 0 to 100 trust score/i.test(q.question));
  assert.ok(publish);
  assert.match(publish!.answer, /deprecated: true/);
  assert.match(publish!.answer, /scores\/batch/);
  assert.match(publish!.answer, /payees\/\{address\}\/score/);
  assert.match(publish!.answer, /payees\/\{address\}\/verdict-fast/);
  assert.match(publish!.answer, /migrating off it/);
});

test("AEO public prose avoids we/our and semicolons in new FAQ copy", () => {
  const base = guideChainBySlug("base");
  assert.ok(base);
  const prose = [
    ...chainsHubFaq(false, null),
    ...chainSlugFaq(base, undefined, false, null),
    ...statisticsFaq(false, null, null),
    ...trustScoreFaq(),
    ...sellerReputationApiFaq(),
  ]
    .map((q) => `${q.question} ${q.answer}`)
    .join("\n");
  assert.doesNotMatch(prose, /\b(we|our|us)\b/i);
  assert.doesNotMatch(prose, /;/);
  assert.doesNotMatch(prose, /—/);
});