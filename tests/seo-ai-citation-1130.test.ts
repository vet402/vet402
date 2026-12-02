// 2026-11-30 AI citation coverage: each question of the weekly AI citation check has an answer page that
// starts with the answer, carries FAQPage JSON-LD that matches the body, and prints counts with a read time.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import {
  agentPaymentSafetyFaq,
  chainsHubFaq,
  checkASellerFaq,
  faqPageJsonLd,
  howToJsonLd,
  ledgerCountsSentence,
  mcpDocsFaq,
  observatoryFaq,
  sellerReputationApiFaq,
  statisticsFaq,
  type AeoFaqItem,
} from "@/lib/x402/aeo-faqs";
import { AeoFaqBlock } from "@/components/site/AeoFaqBlock";
import { REFUNDS_Q12_ANSWER } from "@/lib/x402/refunds-answers";
import { ERC8004_FAQ } from "@/app/erc-8004/page";
import { getPostBySlug } from "@/lib/blog";
import type { L1ChainStats } from "@/lib/observatory/reader";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const READ_AT = "2026-11-30T00:07:10.976Z";
const L1 = { attempts: 23767, settled: 16481, delivered: 15122, endpointsAttempted: 13378, endpointsDelivered: 9522 };

/** Question of the AI citation check → page source that must answer it with FAQPage JSON-LD. */
const QUESTION_PAGES: { q: string; file: string; url: string }[] = [
  { q: "Q1", file: "src/app/x402/check-a-seller/page.tsx", url: "https://vet402.com/x402/check-a-seller" },
  { q: "Q2", file: "src/app/x402/seller-reputation-api/page.tsx", url: "https://vet402.com/x402/seller-reputation-api" },
  { q: "Q3", file: "src/app/x402/refunds/page.tsx", url: "https://vet402.com/x402/refunds" },
  { q: "Q4", file: "src/app/x402/statistics/page.tsx", url: "https://vet402.com/x402/statistics" },
  { q: "Q5", file: "src/app/docs/mcp/page.tsx", url: "https://vet402.com/docs/mcp" },
  { q: "Q6", file: "src/app/x402/trust-score/page.tsx", url: "https://vet402.com/x402/trust-score" },
  { q: "Q7", file: "src/app/observatory/page.tsx", url: "https://vet402.com/observatory" },
  { q: "Q8", file: "src/app/x402/chains/page.tsx", url: "https://vet402.com/x402/chains" },
  { q: "Q9", file: "src/app/x402/check-a-seller/page.tsx", url: "https://vet402.com/x402/check-a-seller" },
  { q: "Q10", file: "src/app/observatory/page.tsx", url: "https://vet402.com/observatory" },
  { q: "Q11", file: "src/app/erc-8004/page.tsx", url: "https://vet402.com/erc-8004" },
  { q: "Q12", file: "src/app/x402/refunds/page.tsx", url: "https://vet402.com/x402/refunds" },
  { q: "Q13", file: "src/app/x402/agent-payment-safety/page.tsx", url: "https://vet402.com/x402/agent-payment-safety" },
  { q: "Q14", file: "src/app/blog/[slug]/page.tsx", url: "https://vet402.com/blog/do-x402-sellers-deliver-after-payment-2026-11" },
];

function bodyText(faq: readonly AeoFaqItem[]): string {
  const html = renderToStaticMarkup(createElement(AeoFaqBlock, { faq, sectionNo: 9 }));
  return new JSDOM(`<!DOCTYPE html><body>${html}</body>`).window.document.body.textContent ?? "";
}

function assertPublicProse(name: string, faq: readonly AeoFaqItem[]) {
  for (const f of faq) {
    for (const text of [f.question, f.answer]) {
      assert.doesNotMatch(text, /[—–]/, `${name}: em-dash in ${text}`);
      assert.doesNotMatch(text, /;/, `${name}: semicolon in ${text}`);
      assert.doesNotMatch(text, /\b(we|us|our)\b/i, `${name}: we/us/our in ${text}`);
    }
  }
}

test("every AI citation question page emits FAQPage JSON-LD", () => {
  for (const { q, file } of QUESTION_PAGES) {
    const src = read(file);
    assert.match(src, /"@type": "FAQPage"|faqPageJsonLd/, `${q} ${file}: missing FAQPage JSON-LD`);
  }
});

test("llms.txt lists every AI citation question page", () => {
  const llms = read("public/llms.txt");
  assert.match(llms, /## Questions and the page that answers each/);
  for (const { q, url } of QUESTION_PAGES) {
    assert.ok(llms.includes(url), `${q}: ${url} missing from llms.txt`);
  }
});

test("new FAQ builders phrase the questions as the check asks them and keep JSON-LD equal to the body", () => {
  const rows = [
    { chain: "Base", label: "Base", network: "eip155:8453", attempts: 10, settled: 8, delivered: 7 },
    { chain: "Base Sepolia", label: "Base Sepolia", network: "eip155:84532", attempts: 3, settled: 3, delivered: 3 },
    { chain: "BSC", label: "BNB Chain", network: "eip155:56", attempts: 4, settled: 1, delivered: 0 },
  ] as unknown as L1ChainStats[];
  const suites: { name: string; faq: AeoFaqItem[]; phrase: RegExp }[] = [
    { name: "check a seller", faq: checkASellerFaq(L1, READ_AT), phrase: /x402 seller is trustworthy before paying/ },
    { name: "bazaar", faq: checkASellerFaq(L1, READ_AT), phrase: /listed in the Bazaar/ },
    { name: "mcp", faq: mcpDocsFaq(L1, READ_AT), phrase: /MCP server to verify x402 sellers/ },
    { name: "observatory list", faq: observatoryFaq(L1, READ_AT), phrase: /x402 sellers verified by test purchase/ },
    { name: "observatory ledger", faq: observatoryFaq(L1, READ_AT), phrase: /public ledger of x402 seller test purchases/ },
    { name: "chains", faq: chainsHubFaq(true, READ_AT, rows), phrase: /Which blockchains support x402 payments/ },
    { name: "statistics", faq: statisticsFaq(true, READ_AT, { l1: L1 }), phrase: /How many x402 sellers/ },
    { name: "reputation", faq: sellerReputationApiFaq(L1, READ_AT), phrase: /How many purchases back/ },
    { name: "agent safety", faq: agentPaymentSafetyFaq(), phrase: /SDK that stops an AI agent/ },
  ];
  for (const { name, faq, phrase } of suites) {
    assert.ok(faq.some((f) => phrase.test(f.question)), `${name}: no question matching ${phrase}`);
    const json = faqPageJsonLd(faq) as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    const text = bodyText(faq);
    for (const row of json.mainEntity) {
      assert.ok(text.includes(row.name), `${name}: question not in body`);
      assert.ok(text.includes(row.acceptedAnswer.text), `${name}: answer not in body`);
    }
    assertPublicProse(name, faq);
  }
});

test("chains answer leaves out testnets and chains with no delivery", () => {
  const rows = [
    { chain: "Base", label: "Base", network: "eip155:8453", attempts: 10, settled: 8, delivered: 7 },
    { chain: "Base Sepolia", label: "Base Sepolia", network: "eip155:84532", attempts: 3, settled: 3, delivered: 3 },
    { chain: "BSC", label: "BNB Chain", network: "eip155:56", attempts: 4, settled: 1, delivered: 0 },
  ] as unknown as L1ChainStats[];
  const answer = chainsHubFaq(true, READ_AT, rows)[0].answer;
  assert.match(answer, /on 1 chains: Base \(7\)/);
  assert.doesNotMatch(answer, /Sepolia|BNB/);
  assert.match(answer, /2026-11-30 00:07 UTC/);
});

test("counts carry the read time, and an unread ledger gives no number", () => {
  const s = ledgerCountsSentence(L1, READ_AT);
  assert.equal(
    s,
    "As of 2026-11-30 00:07 UTC, vet402 had made 23,767 paid attempts across 13,378 x402 endpoints, 9,522 of which delivered at least once. 16,481 settled on chain and 15,122 came back delivered.",
  );
  assert.equal(ledgerCountsSentence(null, READ_AT), null);
  assert.equal(ledgerCountsSentence(L1, null), null);
  const unread = checkASellerFaq(null, null)[1].answer;
  assert.doesNotMatch(unread, /\d{2},\d{3}/);
  assert.match(unread, /retrievedAt/);
});

test("ERC-8004 and the November post answer their questions, and the post's numbers are in its body", () => {
  const erc = ERC8004_FAQ.find((f) => /reputation feedback tied to an x402 payment/.test(f.question));
  assert.ok(erc, "Q11 question missing");
  assertPublicProse("erc-8004", [erc!]);
  const post = getPostBySlug("do-x402-sellers-deliver-after-payment-2026-11");
  assert.ok(post?.answer && post.faq && post.faq.length > 0);
  assert.ok(post!.faq!.some((f) => f.question === "Do x402 sellers deliver after payment?"));
  assertPublicProse("blog", [{ question: "answer", answer: post!.answer! }, ...post!.faq!]);
  const body = post!.body.join(" ");
  const faqText = [post!.answer!, ...post!.faq!.map((f) => f.answer)].join(" ");
  const numbers = faqText.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").match(/\d[\d,.:]*\d|\b\d\b/g) ?? [];
  assert.ok(numbers.length >= 10, "expected the answers to carry the post's numbers");
  for (const n of numbers) {
    if (/^(0|2|202|366)$/.test(n)) continue; // HTTP status and the CSV window, not ledger counts
    assert.ok(body.includes(n), `number ${n} in the answers is not in the post body`);
  }
  for (const n of ["3,537", "3,472", "98.2", "2,925", "2,865", "13:47", "65", "55", "50"]) {
    assert.ok(body.includes(n), `number ${n} in the answer is not in the post body`);
  }
});

test("HowTo JSON-LD numbers its steps from 1", () => {
  const h = howToJsonLd({ name: "n", description: "d", url: "https://vet402.com/x", steps: [{ name: "a", text: "b" }, { name: "c", text: "d" }] });
  assert.equal(h["@type"], "HowTo");
  assert.deepEqual(h.step.map((s) => s.position), [1, 2]);
});

test("refunds Q12 answer follows the public copy rules", () => {
  const src = read("src/app/x402/refunds/page.tsx");
  assert.match(src, /question: "An x402 seller took my payment but returned an error\. What can I do\?"/);
  assert.match(src, /answer: REFUNDS_Q12_ANSWER/);
  assertPublicProse("refunds Q12", [{ question: "An x402 seller took my payment but returned an error. What can I do?", answer: REFUNDS_Q12_ANSWER }]);
});

test("payOrRefuse copy does not claim a refusal before the 402 for every URL outside the catalog", () => {
  // packages/sdk/src/pay-or-refuse.ts: an EVM URL with no record fetches the 402 and reads the payee score.
  const texts = [read("src/lib/x402/agent-payment-safety-sections.ts"), JSON.stringify(agentPaymentSafetyFaq())];
  for (const t of texts) {
    assert.doesNotMatch(t, /when the URL is outside the catalog, (it refuses )?before the 402/);
    assert.doesNotMatch(t, /or when the URL is outside the catalog/);
  }
  assert.match(JSON.stringify(agentPaymentSafetyFaq()), /payee score/);
});
