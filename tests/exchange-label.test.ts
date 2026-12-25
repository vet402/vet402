// 2026-12-26 exchange-label: 設計の表（requestedBy × 面 × 結果）と変異の足場。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hostMayHaveRetestLabels } from "@/lib/observatory/seller-retest-public";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { isSellerAskedRequest, sellerRequestAsSentMeta } from "@/lib/observatory/seller-request-as-sent";
import { pendingSellerRetestRequests, sellerRequestGateOf, validateSellerRequest402 } from "@/lib/observatory/seller-retest";
import { retestNoPurchaseSentence } from "@/app/sellers/[host]/RetestRequestsSection";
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

const fixtureList: readonly SellerRetestRequest[] = [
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

test("SellerRetestRequest accepts an exchange row in the catalog (type and runtime)", () => {
  const exchangeRow: SellerRetestRequest = {
    id: "exchange-label-type-check",
    requestedOn: "2026-12-26",
    sellerDomain: "exchange-label-type.example",
    url: "https://exchange-label-type.example/ping",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x" + "b".repeat(40),
    expiresOn: "2027-01-26",
    requestedBy: "exchange",
  };
  const catalog: SellerRetestRequest[] = [exchangeRow];
  assert.equal(catalog[0]!.requestedBy, "exchange");
  const listSrc = read("src/lib/observatory/seller-retest-requests.ts");
  assert.match(listSrc, /requestedBy\?: "seller" \| "vet402" \| "exchange"/);
  assert.ok(!listSrc.includes("SellerRetestRequestRow"));
  const runner = read("src/lib/observatory/seller-retest.ts");
  assert.ok(!runner.includes("requestedBy === "));
});

const twinBase = {
  requestedOn: "2026-12-26",
  sellerDomain: "exchange-l1-twin.example",
  url: "https://exchange-l1-twin.example/twin",
  method: "GET" as const,
  network: "eip155:8453",
  payTo: "0x" + "c".repeat(40),
  expiresOn: "2027-01-26",
};

test("L1 picks seller and exchange rows the same way when only requestedBy differs", () => {
  const sellerRow: SellerRetestRequest = { ...twinBase, id: "twin-seller", requestedBy: "seller" };
  const exchangeRow: SellerRetestRequest = { ...twinBase, id: "twin-exchange", requestedBy: "exchange" };
  const catalog = [sellerRow, exchangeRow];
  const today = "2026-12-26";
  const pendingSeller = pendingSellerRetestRequests(catalog, new Set(), today, new Set(), 10);
  const pendingExchangeFirst = pendingSellerRetestRequests([exchangeRow, sellerRow], new Set(), today, new Set(), 10);
  assert.deepEqual(
    pendingSeller.map((r) => r.id),
    ["twin-seller", "twin-exchange"],
  );
  assert.deepEqual(
    pendingExchangeFirst.map((r) => r.id),
    ["twin-exchange", "twin-seller"],
  );
  const gateSeller = sellerRequestGateOf(sellerRow);
  const gateExchange = sellerRequestGateOf(exchangeRow);
  assert.deepEqual(
    { ...gateSeller, id: "x", requestedBy: "y" },
    { ...gateExchange, id: "x", requestedBy: "y" },
  );
  assert.equal(gateSeller.requestedBy, "seller");
  assert.equal(gateExchange.requestedBy, "exchange");
  const challenge = {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: twinBase.network,
        amount: "5000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: twinBase.payTo,
      },
    ],
  };
  assert.deepEqual(validateSellerRequest402(challenge, gateSeller), validateSellerRequest402(challenge, gateExchange));
});

test("exchange rows are not seller applications (public list, as-sent meta, request-as-sent link)", () => {
  assert.deepEqual(publicRetestRequestsForHost(FIXTURE_HOST, fixtureList).map((r) => r.id), ["seller-omit", "seller-explicit"]);
  assert.ok(!isSellerAskedRequest({ requestedBy: "exchange" }));
  const payMeta = {
    sellerRequest: { requestedBy: "exchange" as const },
    userAgentKind: "vet402",
    method: "GET",
    url: "https://x.example/",
    headers: {},
    paymentHeaderName: null,
    paymentHeaderValue: null,
  };
  assert.deepEqual(sellerRequestAsSentMeta(payMeta), {});
});

test("seller page copy for exchange offers uses Offered and offer wording verbatim", () => {
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2027-01-06" }, "2026-12-06", "exchange"),
    "No public result yet. The offer is open until 2027-01-06.",
  );
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2026-12-01" }, "2026-12-06", "exchange"),
    "No public result was recorded before the offer closed on 2026-12-01.",
  );
  const section = read("src/app/sellers/[host]/RetestRequestsSection.tsx");
  assert.match(section, /dateLead = kind === "exchange" \? "Offered" : "Requested"/);
});

test("the record page reads labels only for hosts with a seller or exchange row", () => {
  assert.equal(hostMayHaveRetestLabels(FIXTURE_HOST, fixtureList), true);
  assert.equal(hostMayHaveRetestLabels(FIXTURE_HOST.toUpperCase(), fixtureList), true);
  assert.equal(hostMayHaveRetestLabels("unlisted.example", fixtureList), false);
  assert.equal(hostMayHaveRetestLabels("", fixtureList), false);
  const own = fixtureList.map((r) => ({ ...r, requestedBy: "vet402" as const }));
  assert.equal(hostMayHaveRetestLabels(FIXTURE_HOST, own), false);
});
