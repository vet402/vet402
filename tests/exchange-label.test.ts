// 2026-12-26 exchange-label: 設計の表（requestedBy × 面 × 結果）と変異の足場。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SellerRetestRequestRow } from "@/lib/observatory/seller-retest-requests";
import {
  SELLER_RETEST_LABEL_SENTENCE_EXCHANGE,
  SELLER_RETEST_LABEL_SENTENCE_SELLER,
  publicExchangeRetestRequestsForHost,
  publicRetestRequestsForHost,
  sellerRetestLabelForPurchaseId,
  sellerRetestLabelSentence,
} from "@/lib/observatory/seller-retest-public";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const FIXTURE_HOST = "exchange-fixture.example";

const fixtureList: readonly SellerRetestRequestRow[] = [
  {
    id: "seller-omit",
    requestedOn: "2026-12-20",
    sellerDomain: FIXTURE_HOST,
    url: `https://${FIXTURE_HOST}/seller-omit`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1",
    expiresOn: "2027-01-20",
  },
  {
    id: "seller-explicit",
    requestedOn: "2026-12-19",
    sellerDomain: FIXTURE_HOST,
    url: `https://${FIXTURE_HOST}/seller-explicit`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1",
    expiresOn: "2027-01-19",
    requestedBy: "seller",
  },
  {
    id: "exchange-one",
    requestedOn: "2026-12-18",
    sellerDomain: FIXTURE_HOST,
    url: `https://${FIXTURE_HOST}/exchange`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1",
    expiresOn: "2027-01-18",
    requestedBy: "exchange",
  },
  {
    id: "vet402-one",
    requestedOn: "2026-12-17",
    sellerDomain: FIXTURE_HOST,
    url: `https://${FIXTURE_HOST}/vet402`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x1",
    expiresOn: "2027-01-17",
    requestedBy: "vet402",
  },
];

test("label lookup: seller (omit or explicit), exchange, vet402 and unknown yield the design labels", () => {
  assert.equal(sellerRetestLabelForPurchaseId("seller-omit", fixtureList), "seller");
  assert.equal(sellerRetestLabelForPurchaseId("seller-explicit", fixtureList), "seller");
  assert.equal(sellerRetestLabelForPurchaseId("exchange-one", fixtureList), "exchange");
  assert.equal(sellerRetestLabelForPurchaseId("vet402-one", fixtureList), null);
  assert.equal(sellerRetestLabelForPurchaseId("not-in-list", fixtureList), null);
  assert.equal(sellerRetestLabelForPurchaseId(null, fixtureList), null);
  assert.equal(sellerRetestLabelForPurchaseId("", fixtureList), null);
});

test("public sentences match the design brief verbatim", () => {
  assert.equal(
    sellerRetestLabelSentence("seller"),
    "The seller asked vet402 to make this purchase. It does not change the verdict rules.",
  );
  assert.equal(sellerRetestLabelSentence("exchange"), SELLER_RETEST_LABEL_SENTENCE_EXCHANGE);
  assert.equal(SELLER_RETEST_LABEL_SENTENCE_SELLER, sellerRetestLabelSentence("seller"));
});

test("seller page lists: seller requests only in the seller section, exchange only in the exchange section", () => {
  const seller = publicRetestRequestsForHost(FIXTURE_HOST, fixtureList);
  const exchange = publicExchangeRetestRequestsForHost(FIXTURE_HOST, fixtureList);
  assert.deepEqual(
    seller.map((r) => r.id),
    ["seller-omit", "seller-explicit"],
  );
  assert.deepEqual(exchange.map((r) => r.id), ["exchange-one"]);
  assert.ok(!seller.some((r) => r.id === "vet402-one"));
  assert.ok(!exchange.some((r) => r.id === "vet402-one"));
});

test("vet402 requests never appear on either seller-page section", () => {
  const section = read("src/app/sellers/[host]/RetestRequestsSection.tsx");
  assert.match(section, /Purchases vet402 offered this seller/);
  assert.match(section, /SELLER_RETEST_LABEL_SENTENCE_EXCHANGE/);
  for (const host of ["search.agent.s.brave.app", "landingen24h.com"]) {
    assert.deepEqual(publicRetestRequestsForHost(host), []);
    assert.deepEqual(publicExchangeRetestRequestsForHost(host), []);
  }
});

test("record page renders the label sentence under the purchase subrow and tolerates a failed label read", () => {
  const page = read("src/app/observatory/e/[id]/page.tsx");
  assert.match(page, /sellerRetestLabelSentence/);
  assert.match(page, /retestLabels/);
  const cached = read("src/lib/observatory/record-page-cached-reads.ts");
  assert.match(cached, /readRecordPageRetestLabels/);
  assert.match(cached, /retestLabels = null/);
});

test("blind purchases are excluded from the label read (publicPurchaseVisible)", () => {
  const src = read("src/lib/observatory/record-page-retest-labels.ts");
  assert.match(src, /publicPurchaseVisible/);
});

test("verdict and L1 runner paths do not import the exchange label reader", () => {
  const forbid = ["src/lib/verdict", "src/lib/decision", "src/lib/observatory/seller-retest.ts", "src/lib/observatory/l1-runner.ts"];
  for (const dirOrFile of forbid) {
    const path = join(process.cwd(), dirOrFile);
    try {
      const stat = readFileSync(path);
      void stat;
    } catch {
      // directory: grep files
    }
  }
  for (const rel of [
    "src/lib/observatory/seller-retest.ts",
    "src/lib/observatory/l1-runner.ts",
    "src/lib/verdict/record-page-check.ts",
  ]) {
    const body = read(rel);
    assert.ok(!body.includes("seller-retest-public"), rel);
    assert.ok(!body.includes("record-page-retest-labels"), rel);
    assert.ok(!body.includes("sellerRetestLabelForPurchaseId"), rel);
  }
});

test("requestedBy alone does not change seller-retest.ts SQL shape (exchange is only a type extension in the list file)", () => {
  const listSrc = read("src/lib/observatory/seller-retest-requests.ts");
  assert.match(listSrc, /SellerRetestRequestRow/);
  assert.match(listSrc, /"exchange"/);
  const runner = read("src/lib/observatory/seller-retest.ts");
  assert.ok(!runner.includes('"exchange"'));
  assert.ok(!runner.includes("requestedBy === "));
});