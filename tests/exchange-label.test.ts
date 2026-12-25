// 2026-12-26 exchange-label: 設計の表（requestedBy × 面 × 結果）と変異の足場。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hostMayHaveRetestLabels } from "@/lib/observatory/seller-retest-public";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { isSellerAskedRequest, sellerRequestAsSentMeta } from "@/lib/observatory/seller-request-as-sent";
import {
  pendingSellerRetestRequests,
  sellerRequestGateOf,
  sellerRequestUnpaidOf,
  validateSellerRequest402,
} from "@/lib/observatory/seller-retest";
import { __setDbForTests } from "@/lib/db/client";
import { retestNoPurchaseSentence, retestSellerIntro } from "@/app/sellers/[host]/RetestRequestsSection";
import {
  RETEST_LABELS_UNAVAILABLE_SENTENCE,
  RETEST_OUTCOMES_UNREADABLE_SENTENCE,
  SELLER_RETEST_EXCHANGE_SECTION_INTRO,
  SELLER_RETEST_LABEL_SENTENCE_EXCHANGE,
  SELLER_RETEST_LABEL_SENTENCE_SELLER,
  publicExchangeRetestRequestsForHost,
  publicRetestRequestsForHost,
  getExchangeRetestSectionCached,
  readExchangeRetestSection,
  retestRowsOrUnreadable,
  readSellerRetestSection,
  sellerRetestLabelForPurchaseId,
  sellerRetestLabelSentence,
} from "@/lib/observatory/seller-retest-public";
import { readRecordPageRetestLabels } from "@/lib/observatory/record-page-retest-labels";
import { recordRowKey } from "@/lib/sellers/board";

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
  assert.match(section, /SELLER_RETEST_EXCHANGE_SECTION_INTRO/);
  for (const host of ["search.agent.s.brave.app", "landingen24h.com"]) {
    assert.deepEqual(publicRetestRequestsForHost(host), []);
    assert.deepEqual(publicExchangeRetestRequestsForHost(host), []);
  }
  assert.deepEqual(publicRetestRequestsForHost(FIXTURE_HOST, fixtureList).map((r) => r.id), ["seller-omit", "seller-explicit"]);
  assert.ok(!publicExchangeRetestRequestsForHost(FIXTURE_HOST, fixtureList).some((r) => r.id === "vet402-one"));
});

test("exchange section intro and unavailable copy match the design brief verbatim", () => {
  assert.equal(
    SELLER_RETEST_EXCHANGE_SECTION_INTRO,
    "vet402 offered these purchases to the seller as part of an exchange. vet402 publishes each result either way, and the offer does not change the verdict rules.",
  );
  assert.equal(
    RETEST_LABELS_UNAVAILABLE_SENTENCE,
    "vet402 could not read who started each purchase below. Some may have been requested by the seller or offered by vet402.",
  );
  assert.equal(RETEST_OUTCOMES_UNREADABLE_SENTENCE, "The result could not be read just now.");
});

test("verdict, decision and L1 paths do not read the exchange label", () => {
  const under = (dir: string) =>
    readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => `${dir}/${f}`);
  const files = [
    ...under("src/lib/verdict"),
    ...under("src/lib/decision"),
    "src/lib/observatory/seller-retest.ts",
    "src/lib/observatory/l1-runner.ts",
  ];
  assert.ok(files.length > 20, `walked only ${files.length} files`);
  for (const rel of files) {
    const body = read(rel);
    for (const word of ["seller-retest-public", "record-page-retest-labels", "sellerRetestLabelForPurchaseId"])
      assert.ok(!body.includes(word), `${rel} reads ${word}`);
  }
});

test("the seller section promises a record link only when the results were read", () => {
  const full =
    "The seller asked vet402 to buy these URLs again. Each request is listed in the public repository, and each purchase links to its record.";
  assert.equal(retestSellerIntro([{}]), full);
  assert.equal(
    retestSellerIntro([{ outcomesUnreadable: true }, {}]),
    "The seller asked vet402 to buy these URLs again. Each request is listed in the public repository.",
  );
  assert.match(read("src/app/sellers/[host]/RetestRequestsSection.tsx"), /\{retestSellerIntro\(sellerRows\)\}/);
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

test("sellerRequestUnpaidOf is unchanged when only requestedBy differs (seller-retest.ts line 214 area)", () => {
  const sellerRow: SellerRetestRequest = { ...twinBase, id: "twin-seller-unpaid", requestedBy: "seller" };
  const exchangeRow: SellerRetestRequest = { ...twinBase, id: "twin-exchange-unpaid", requestedBy: "exchange" };
  const payer = "0x" + "d".repeat(40);
  assert.deepEqual(sellerRequestUnpaidOf(sellerRow, payer), sellerRequestUnpaidOf(exchangeRow, payer));
  assert.notEqual(sellerRequestGateOf(sellerRow).requestedBy, sellerRequestGateOf(exchangeRow).requestedBy);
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

const REQUEST_ID: Record<"omit" | "seller" | "exchange", string> = {
  omit: "seller-omit",
  seller: "seller-explicit",
  exchange: "exchange-one",
};

type RequestedKind = keyof typeof REQUEST_ID;

function mockDbRows(
  rows: { attemptedAt: Date; status: string; txHash: string | null; sellerRequestId: string | null; blind?: boolean }[],
) {
  return {
    execute: async () =>
      rows.map((r) => ({
        attempted_at: r.attemptedAt,
        status: r.status,
        tx_hash: r.txHash,
        seller_request_id: r.sellerRequestId,
        ...(r.blind ? { blind_until: new Date(Date.now() + 86_400_000) } : {}),
      })),
  };
}

const deliveredAt = new Date("2026-12-26T12:00:00.000Z");
const undeliveredAt = new Date("2026-12-26T14:00:00.000Z");

for (const kind of ["omit", "seller", "exchange"] as const) {
  const reqId = REQUEST_ID[kind];
  const expectLabel = kind === "exchange" ? "exchange" : kind === "omit" || kind === "seller" ? "seller" : null;

  test(`record page × ${kind} × delivered: purchase row gets the ${expectLabel} label`, async () => {
    const labels = await readRecordPageRetestLabels(
      mockDbRows([{ attemptedAt: deliveredAt, status: "settled", txHash: null, sellerRequestId: reqId }]) as never,
      "ep",
      fixtureList,
    );
    const key = recordRowKey(deliveredAt, "settled", null);
    assert.equal(labels.get(key), expectLabel);
    assert.equal(sellerRetestLabelSentence(expectLabel!), kind === "exchange" ? SELLER_RETEST_LABEL_SENTENCE_EXCHANGE : SELLER_RETEST_LABEL_SENTENCE_SELLER);
  });

  test(`record page × ${kind} × not delivered: undelivered settled row still gets a label`, async () => {
    const labels = await readRecordPageRetestLabels(
      mockDbRows([{ attemptedAt: undeliveredAt, status: "settled", txHash: "0xabc", sellerRequestId: reqId }]) as never,
      "ep",
      fixtureList,
    );
    assert.equal(labels.get(recordRowKey(undeliveredAt, "settled", "0xabc")), expectLabel);
  });

  test(`record page × ${kind} × no purchase: empty map`, async () => {
    const labels = await readRecordPageRetestLabels(mockDbRows([]) as never, "ep", fixtureList);
    assert.equal(labels.size, 0);
  });

  test(`seller page × ${kind} × no purchase: request stays listed with offer/request wording`, async () => {
    const section =
      kind === "exchange"
        ? await readExchangeRetestSection({ execute: async () => [] } as never, FIXTURE_HOST, fixtureList)
        : await readSellerRetestSection({ execute: async () => [] } as never, FIXTURE_HOST, fixtureList);
    const row = section.find((r) => r.id === reqId);
    assert.ok(row, kind);
    assert.equal(row!.purchases.length, 0);
    assert.equal(row!.outcomesUnreadable, undefined);
  });

  test(`seller page × ${kind} × read failed: row stays with unreadable sentence`, async () => {
    const failDb = { execute: async () => { throw new Error("read_fail"); } } as never;
    const read = kind === "exchange" ? readExchangeRetestSection : readSellerRetestSection;
    const listed = kind === "exchange" ? publicExchangeRetestRequestsForHost : publicRetestRequestsForHost;
    // 作り置きの内側の読みは投げる。ここで答えに直すと、失敗が期限まで作り置きに残る。
    await assert.rejects(read(failDb, FIXTURE_HOST, fixtureList), /read_fail/);
    await assert.rejects(read(null, FIXTURE_HOST, fixtureList), /database unavailable/);
    const section = await retestRowsOrUnreadable(
      listed(FIXTURE_HOST, fixtureList),
      () => read(failDb, FIXTURE_HOST, fixtureList),
      "test.retest-section",
    );
    const row = section.find((r) => r.id === reqId);
    assert.ok(row);
    assert.equal(row.outcomesUnreadable, true);
    assert.deepEqual(row.purchases, []);
  });
}

test("record page × vet402 × any: no label on the purchase row", async () => {
  const labels = await readRecordPageRetestLabels(
    mockDbRows([{ attemptedAt: deliveredAt, status: "settled", txHash: null, sellerRequestId: "vet402-one" }]) as never,
    "ep",
    fixtureList,
  );
  assert.equal(labels.size, 0);
});

test("seller page × vet402 × any: not listed on either section", async () => {
  assert.ok(!fixtureList.some((r) => r.id === "vet402-one" && publicRetestRequestsForHost(FIXTURE_HOST, fixtureList).some((x) => x.id === "vet402-one")));
  const seller = await readSellerRetestSection({ execute: async () => [] } as never, FIXTURE_HOST, fixtureList);
  const exchange = await readExchangeRetestSection({ execute: async () => [] } as never, FIXTURE_HOST, fixtureList);
  assert.ok(!seller.some((r) => r.id === "vet402-one"));
  assert.ok(!exchange.some((r) => r.id === "vet402-one"));
});

test("record page × label SQL throw: readRecordPageRetestLabels propagates (cached-reads maps to unavailable)", async () => {
  await assert.rejects(
    () => readRecordPageRetestLabels({ execute: async () => { throw new Error("read_fail"); } } as never, "ep"),
    /read_fail/,
  );
});

test("seller page × exchange × delivered: purchase appears only under exchange section", async () => {
  const iso = "2026-12-26T12:00:00.000Z";
  const db = {
    execute: async () => [
      {
        request_id: "exchange-one",
        endpoint_id: "e1",
        attempted_at: iso,
        status: "settled",
        http_status_paid: 200,
        payload_non_empty: true,
        async_result_delivered: false,
      },
    ],
  };
  const exchange = await readExchangeRetestSection(db as never, FIXTURE_HOST, fixtureList);
  const seller = await readSellerRetestSection(db as never, FIXTURE_HOST, fixtureList);
  assert.equal(exchange.find((r) => r.id === "exchange-one")!.purchases.length, 1);
  assert.ok(!seller.some((r) => r.id === "exchange-one"));
});

test("hosts without catalog seller or exchange rows do not get label reads (state none)", async () => {
  assert.equal(hostMayHaveRetestLabels("parity-unlisted.example"), false);
});

test("mutation hook: label read failure maps to unavailable in readRecordPageData", () => {
  const src = read("src/lib/observatory/record-page-cached-reads.ts");
  assert.match(src, /if \(!db\) \{\s*retestLabels = \{ state: "unavailable" \}/);
  assert.match(src, /catch \(error\) \{[\s\S]*retestLabels = \{ state: "unavailable" \}/);
});

test("mutation hook: exchange purchases map to the exchange label sentence path", () => {
  assert.equal(sellerRetestLabelForPurchaseId("exchange-one", fixtureList), "exchange");
  assert.notEqual(sellerRetestLabelSentence("exchange"), sellerRetestLabelSentence("seller"));
});

test("mutation hook: blind purchases stay out of the label SQL", () => {
  const src = read("src/lib/observatory/record-page-retest-labels.ts");
  assert.match(src, /publicPurchaseVisible/);
});

test("mutation hook: hostMayHaveRetestLabels is not unconditionally true", () => {
  assert.equal(hostMayHaveRetestLabels("unlisted.example", fixtureList), false);
  const src = read("src/lib/observatory/seller-retest-public.ts");
  assert.doesNotMatch(src, /function hostMayHaveRetestLabels[\s\S]*return true;/);
});

test("seller page × db null × exchange catalog host: rows stay listed with unreadable outcomes", async () => {
  __setDbForTests(null);
  try {
    const rows = await getExchangeRetestSectionCached("legible-check.ezealfa.workers.dev");
    assert.ok(rows.length >= 2);
    assert.ok(rows.every((r) => r.outcomesUnreadable === true));
    assert.ok(rows.every((r) => r.requestedOn));
  } finally {
    __setDbForTests(null);
  }
});
