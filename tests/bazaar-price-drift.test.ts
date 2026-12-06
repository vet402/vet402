// 2026-12-06: /x402/bazaar-price-drift。掲載価格と 402 の価格を額で直接比べる（L0 の fail_reason に頼らない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyProbe,
  comparePriceTerms,
  driftHeadlineSentence,
  summarizeDrift,
  type DriftGroupRow,
  type ProbePriceFacts,
} from "@/lib/observatory/bazaar-price-drift";
import {
  DRIFT_MEASUREMENT_TECHNIQUE,
  DRIFT_PAGE_DESCRIPTION,
  DRIFT_PAGE_TITLE,
  DRIFT_PATH,
} from "@/lib/observatory/bazaar-price-drift-copy";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const declared = (amount: string, asset = USDC, network = "base") => ({ amount, asset, network, payTo: "0xabc" });
const offer = (amount: string, asset = USDC, network = "eip155:8453") => ({ amount, asset, network, payTo: "0xabc" });

test("compare: same, higher, lower by amount, asset compared case-insensitively, network via CAIP-2", () => {
  assert.equal(comparePriceTerms(declared("10000"), [offer("10000")]), "matches");
  assert.equal(comparePriceTerms(declared("10000"), [offer("20000")]), "higher");
  assert.equal(comparePriceTerms(declared("10000"), [offer("5000")]), "lower");
  assert.equal(comparePriceTerms(declared("10000", USDC.toLowerCase()), [offer("10000")]), "matches");
  // one of several offers asks the listed amount
  assert.equal(comparePriceTerms(declared("10000"), [offer("20000"), offer("10000")]), "matches");
  // the cheapest offer decides when none matches
  assert.equal(comparePriceTerms(declared("10000"), [offer("20000"), offer("9000")]), "lower");
  // amounts are compared as integers, not strings
  assert.equal(comparePriceTerms(declared("9"), [offer("10")]), "higher");
  assert.equal(comparePriceTerms(declared("100000000000000000000"), [offer("99999999999999999999")]), "lower");
});

test("compare: offers on another asset or network are not compared", () => {
  assert.equal(comparePriceTerms(declared("10000"), [offer("10000", "0xdead")]), "asset_or_network");
  assert.equal(comparePriceTerms(declared("10000"), [offer("10000", USDC, "eip155:84532")]), "asset_or_network");
  assert.equal(comparePriceTerms(declared("10000"), [offer("1", "0xdead"), offer("20000")]), "higher");
});

test("compare: unreadable amounts are not guessed", () => {
  assert.equal(comparePriceTerms(null, [offer("1")]), "amount_not_stored");
  assert.equal(comparePriceTerms(declared("10000"), []), "amount_not_stored");
  assert.equal(comparePriceTerms(declared("0.01"), [offer("10000")]), "amount_not_stored");
  assert.equal(comparePriceTerms(declared("10000"), [offer("ten")]), "amount_not_stored");
});

const base: ProbePriceFacts = {
  probed: true,
  httpStatus: 402,
  has402Challenge: true,
  acceptsValid: true,
  priceConsistent: true,
  declared: null,
  offered: null,
};

test("classify: L0 verdict words are not read, the stored amounts are", () => {
  assert.equal(classifyProbe({ ...base, probed: false }), null);
  assert.equal(classifyProbe({ ...base, httpStatus: null }), "not_read");
  assert.equal(classifyProbe({ ...base, httpStatus: 429 }), "not_read");
  assert.equal(classifyProbe({ ...base, httpStatus: 200 }), "no_402");
  assert.equal(classifyProbe({ ...base, httpStatus: 404 }), "no_402");
  assert.equal(classifyProbe({ ...base, acceptsValid: false }), "unreadable_402");
  assert.equal(classifyProbe(base), "matches");
  assert.equal(classifyProbe({ ...base, priceConsistent: false }), "amount_not_stored");
  // A probe that a future rule calls consistent but that stored both amounts is still counted by amount.
  assert.equal(classifyProbe({ ...base, priceConsistent: true, declared: declared("10000"), offered: [offer("5000")] }), "lower");
  assert.equal(classifyProbe({ ...base, priceConsistent: false, declared: declared("10000"), offered: [offer("20000")] }), "higher");
  // metadata mismatch (payTo) with the listed price: price matches
  assert.equal(classifyProbe({ ...base, declared: declared("10000"), offered: [{ ...offer("10000"), payTo: "0xother" }] }), "matches");
});

test("summary: totals, not-probed, not-read, and payTo ranking", () => {
  const row = (over: Partial<DriftGroupRow>): DriftGroupRow => ({ ...base, payTo: "0xAAA", host: "a.example", n: 1, ...over });
  const s = summarizeDrift([
    row({ n: 3 }),
    row({ n: 2, declared: declared("10"), offered: [offer("20")] }),
    row({ n: 1, declared: declared("10"), offered: [offer("5")] }),
    row({ payTo: "0xbbb", host: "b.example", n: 4, declared: declared("10"), offered: [offer("20")] }),
    row({ payTo: "0xbbb", host: "c.example", n: 1 }),
    row({ payTo: "0xccc", n: 5 }),
    row({ payTo: null, host: null, n: 2, probed: false }),
    row({ payTo: "0xddd", n: 1, httpStatus: null }),
  ]);
  assert.equal(s.listed, 19);
  assert.equal(s.notProbed, 2);
  assert.equal(s.current.not_read, 1);
  assert.equal(s.current.measured, 16);
  assert.equal(s.current.matches, 9);
  assert.equal(s.current.higher, 6);
  assert.equal(s.current.lower, 1);
  assert.deepEqual(
    s.topPayTos.map((p) => [p.payTo, p.host, p.measured, p.higher, p.lower]),
    [
      ["0xbbb", "b.example", 5, 4, 0],
      ["0xAAA", "a.example", 6, 2, 1],
    ],
  );
});

test("headline sentence is built from the read numbers and keeps the public English rules", () => {
  const s = summarizeDrift([{ ...base, payTo: "0xa", host: "a", n: 1234 }]);
  const line = driftHeadlineSentence({ ...s, weekly: [], latestProbeAt: null }, "2026-12-06T10:20:30Z");
  assert.match(line, /^As of 2026-12-06 10:20 UTC, vet402 read the live 402 of 1,234 active CDP Bazaar listings/);
  for (const text of [line, DRIFT_PAGE_TITLE, DRIFT_PAGE_DESCRIPTION, DRIFT_MEASUREMENT_TECHNIQUE]) {
    assert.ok(!/[;—]/.test(text), `semicolon or em dash: ${text}`);
    assert.ok(!/\b(we|our|us)\b/i.test(text), `first person plural: ${text}`);
  }
});

test("page prose keeps the public English rules and has no fixed counts", () => {
  const page = read("src/app/x402/bazaar-price-drift/page.tsx");
  const jsxText = page
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*|import )/.test(l) && !l.includes("className=") && !l.includes("=>"))
    .join("\n");
  assert.ok(!jsxText.includes("—"), "em dash in page prose");
  assert.ok(!/\b(we|our)\b/i.test(jsxText.replace(/<[^>]+>/g, " ")), "first person plural in page prose");
  // Counts come from the read, not from the text: no four-digit-or-more literal numbers outside dates.
  assert.ok(!/[^\d-]\d{1,3},\d{3}\b/.test(page), "a fixed count is written in the page");
  assert.match(page, /datasetJsonLd\(/);
  assert.match(page, /getBazaarPriceDriftCached/);
});

test("discovery: sitemap, llms.txt and the statistics page point at the new page", async () => {
  const urls = await sitemap();
  assert.ok(urls.some((e) => e.url === `${SITE_URL}${DRIFT_PATH}`), "sitemap missing the drift page");
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`https://vet402.com${DRIFT_PATH}`));
  assert.ok(llms.includes(`https://vet402.com${DRIFT_PATH}.json`));
  assert.ok(!/bazaar-price-drift[^\n]*;/.test(llms), "semicolon in the llms.txt lines");
  assert.match(read("src/app/x402/statistics/page.tsx"), /href="\/x402\/bazaar-price-drift"/);
});

test("the JSON route does not read the page cache, so retrievedAt is the time of the read", () => {
  const route = read("src/app/x402/bazaar-price-drift.json/route.ts");
  assert.ok(!/from\s+["'][^"']*cached-reads["']/.test(route));
  assert.match(route, /readBazaarPriceDriftFromEnv/);
});

test("the drift module does not use the L0 fail reason", () => {
  const src = read("src/lib/observatory/bazaar-price-drift.ts");
  assert.ok(!/fail_reason|failReason/.test(src.replace(/\/\/.*$/gm, "")), "the drift count must not read fail_reason");
});
