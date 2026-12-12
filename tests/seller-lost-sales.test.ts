// 受けそこねの区分。分析（lost_sales.md）の排他順を、行の根拠だけで決める。
// 売り手側ではない形が売り手側になると、この試験が落ちる。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOST_SALE_FIX,
  LOST_SALE_LABEL,
  SELLER_LOST_KINDS,
  classifyLostSale,
  evidenceFromDbRow,
  summarizeLostSales,
  type LostSaleAttempt,
  type LostSaleEvidence,
  type SellerLostKind,
} from "@/lib/sellers/lost-sales";

const CDP_REASON =
  'Facilitator settle failed: {"errorMessage":"A valid payment method is required to complete this transaction. Please add a payment method to your account.","errorLink":"https://docs.cdp.coinbase.com/get-started/docs/errors"}';

function ev(p: Partial<LostSaleEvidence> = {}): LostSaleEvidence {
  return {
    status: "settle_failed",
    httpStatusPaid: null,
    errorReason: null,
    receiptSuccess: false,
    hasNonce: true,
    spentUnits: "1000",
    exactTransfers: 0,
    refusal: null,
    protocol: null,
    catalogNetwork: "eip155:8453",
    network: "eip155:8453",
    declaredAmount: null,
    declaredPayTo: null,
    accepts: [],
    payloadNonEmpty: null,
    hasTx: false,
    ...p,
  };
}

function seller(row: LostSaleEvidence, kind: SellerLostKind): void {
  assert.deepEqual(classifyLostSale(row), { side: "seller", kind });
}

function notSeller(row: LostSaleEvidence): void {
  const got = classifyLostSale(row);
  assert.equal(got.side, "not_seller", `${got.side} ${"kind" in got ? got.kind : ""}`);
}

test("CDP の settle 拒否（errorReason に支払い方法の文か docs.cdp.coinbase.com）は売り手側", () => {
  seller(ev({ errorReason: CDP_REASON, httpStatusPaid: 402 }), "cdp_settle_rejected");
  seller(
    ev({
      errorReason: "Facilitator settle failed https://docs.cdp.coinbase.com/x",
      httpStatusPaid: 400,
    }),
    "cdp_settle_rejected",
  );
});

test("Facilitator settle failed でも CDP の文もホストも無い行は売り手側にしない", () => {
  notSeller(ev({ errorReason: "Facilitator settle failed: other gateway", httpStatusPaid: 500 }));
});

test("有料の 5xx は売り手側。未署名の 5xx は先に vet402 側で、売り手側にしない", () => {
  seller(ev({ httpStatusPaid: 502 }), "paid_5xx");
  seller(ev({ httpStatusPaid: 503 }), "paid_5xx");
  seller(ev({ httpStatusPaid: 500 }), "paid_5xx");
  seller(ev({ httpStatusPaid: 504 }), "paid_5xx");
  notSeller(ev({ httpStatusPaid: 500, hasNonce: false, spentUnits: "0" }));
});

test("HTTP 402 で facilitator の文が無い行は、例文でも宣言の入力でもどちらでもなくても売り手側にしない", () => {
  notSeller(ev({ httpStatusPaid: 402, errorReason: null }));
  notSeller(ev({ httpStatusPaid: 402, errorReason: "" }));
  notSeller(ev({ httpStatusPaid: 402, errorReason: "No matching payment requirements" }));
});

test("未決済の 4xx と応答なしと 308 と着金の取り違えは売り手側にしない", () => {
  for (const http of [400, 422, 404, 401, 403, 409, 415]) notSeller(ev({ httpStatusPaid: http }));
  notSeller(ev({ httpStatusPaid: null }));
  notSeller(ev({ httpStatusPaid: 308 }));
  notSeller(ev({ httpStatusPaid: 429 }));
  notSeller(ev({ httpStatusPaid: null, exactTransfers: 2, network: "stellar:pubnet" }));
  notSeller(ev({ httpStatusPaid: 200 }));
});

test("無料枠・Worker 上限・request_failed_not_settled・success で tx 無しは、HTTP 402 より先に売り手側", () => {
  seller(ev({ errorReason: "free_tier_exhausted for host", httpStatusPaid: 402 }), "free_tier_exhausted");
  seller(
    ev({ errorReason: "Too many subrequests by this Worker", httpStatusPaid: 402, network: "eip155:42161" }),
    "worker_subrequest_limit",
  );
  seller(ev({ errorReason: "request_failed_not_settled", receiptSuccess: false, httpStatusPaid: 402 }), "request_failed_not_settled");
  seller(ev({ receiptSuccess: true, hasTx: false, httpStatusPaid: 200 }), "receipt_success_no_tx");
  notSeller(ev({ errorReason: "request_failed_not_settled extra", httpStatusPaid: null }));
  notSeller(ev({ receiptSuccess: true, hasTx: true, httpStatusPaid: 200 }));
});

test("no_eligible_accept の fee_payer_absent は tempo かつ mpp のときだけ売り手側", () => {
  seller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      httpStatusPaid: null,
      refusal: "fee_payer_absent",
      protocol: "mpp",
      catalogNetwork: "eip155:4217",
      network: null,
    }),
    "fee_payer_absent",
  );
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "fee_payer_absent",
      protocol: null,
      catalogNetwork: "eip155:4217",
    }),
  );
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "fee_payer_absent",
      protocol: "mpp",
      catalogNetwork: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    }),
  );
});

test("理由の語が無い no_eligible_accept と、Hedera 以外の asset_unsupported は売り手側にしない", () => {
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: null,
      catalogNetwork: "solana:mainnet",
      network: "solana:mainnet",
    }),
  );
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "",
      catalogNetwork: "eip155:8453",
    }),
  );
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "seller_memo",
      protocol: "mpp",
      catalogNetwork: "eip155:4217",
    }),
  );
  notSeller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "asset_unsupported",
      catalogNetwork: "stellar:pubnet",
      network: "stellar:pubnet",
    }),
  );
  seller(
    ev({
      status: "no_eligible_accept",
      hasNonce: false,
      spentUnits: "0",
      refusal: "asset_unsupported",
      catalogNetwork: "hedera:mainnet",
      network: null,
    }),
    "hedera_asset_unsupported",
  );
});

test("price_mismatch は保存した accept の額が宣言と違うときだけ売り手側", () => {
  seller(
    ev({
      status: "price_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredAmount: "1000",
      accepts: [{ amount: "1000", payTo: "0xabc" }, { amount: "2000", payTo: "0xabc" }],
    }),
    "price_mismatch",
  );
  notSeller(
    ev({
      status: "price_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredAmount: "1000",
      accepts: [{ amount: "1000", payTo: "0xabc" }],
    }),
  );
  notSeller(ev({ status: "price_mismatch", hasNonce: false, spentUnits: "0", declaredAmount: "1000", accepts: [] }));
});

test("payto_mismatch は accept の payTo が宣言と違うときだけ売り手側", () => {
  seller(
    ev({
      status: "payto_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredPayTo: "0xAbC",
      accepts: [{ amount: "1000", payTo: "0xdef" }],
    }),
    "payto_mismatch",
  );
  notSeller(
    ev({
      status: "payto_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredPayTo: "0xAbC",
      accepts: [{ amount: "1000", payTo: "0xabc" }],
    }),
  );
  notSeller(ev({ status: "payto_mismatch", hasNonce: false, spentUnits: "0", declaredPayTo: "0xabc", accepts: [] }));
});

function deliveredDb(exact: unknown, decided?: unknown): Record<string, unknown> {
  return {
    status: "delivered_no_receipt",
    http_status_paid: 200,
    error_reason: null,
    receipt_success: false,
    has_nonce: true,
    spent_units: "1000",
    exact_transfers: exact,
    chain_read_decided: decided,
    refusal: null,
    protocol: null,
    catalog_network: "eip155:8453",
    network: "eip155:8453",
    declared_amount: null,
    declared_pay_to: null,
    accepts: null,
    payload_non_empty: true,
    has_tx: false,
  };
}

function aside(row: LostSaleEvidence): void {
  assert.deepEqual(classifyLostSale(row), { side: "not_counted", kind: "delivered_no_receipt" });
}

test("本文がある delivered_no_receipt は、着金の読みと decided を見ずに数えない側", () => {
  aside(evidenceFromDbRow(deliveredDb(0, true)));
  aside(evidenceFromDbRow(deliveredDb(0, false)));
  aside(evidenceFromDbRow(deliveredDb("0")));
  aside(evidenceFromDbRow(deliveredDb(null, false)));
  aside(evidenceFromDbRow(deliveredDb(undefined, true)));
  aside(evidenceFromDbRow(deliveredDb(3, true)));
  const missing = evidenceFromDbRow(deliveredDb(null));
  assert.equal(missing.exactTransfers, null);
  aside(missing);
});

test("着金の本数が未読でも、有料 5xx は HTTP の事実で売り手側のまま", () => {
  seller(
    evidenceFromDbRow({
      status: "settle_failed",
      http_status_paid: 503,
      error_reason: null,
      receipt_success: false,
      has_nonce: true,
      spent_units: "1000",
      exact_transfers: null,
      chain_read_decided: false,
      has_tx: false,
    }),
    "paid_5xx",
  );
});

test("宣言か accept の額が行に無い price_mismatch と、payTo が行に無い payto_mismatch は売り手側にしない", () => {
  notSeller(
    ev({
      status: "price_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredAmount: null,
      accepts: [{ amount: "2000", payTo: "0xabc" }],
    }),
  );
  notSeller(
    ev({
      status: "price_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredAmount: "",
      accepts: [{ amount: "2000", payTo: "0xabc" }],
    }),
  );
  notSeller(
    ev({
      status: "price_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredAmount: "1000",
      accepts: [{ amount: null, payTo: "0xabc" }],
    }),
  );
  notSeller(
    ev({
      status: "payto_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredPayTo: null,
      accepts: [{ amount: "1000", payTo: "0xdef" }],
    }),
  );
  notSeller(
    ev({
      status: "payto_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredPayTo: "",
      accepts: [{ amount: "1000", payTo: "0xdef" }],
    }),
  );
  notSeller(
    ev({
      status: "payto_mismatch",
      hasNonce: false,
      spentUnits: "0",
      declaredPayTo: "0xabc",
      accepts: [{ amount: "1000", payTo: null }],
    }),
  );
});

test("delivered_no_receipt は HTTP 200・本文あり・tx 無しのときだけ数えない側。網と着金の読みでは分けない", () => {
  aside(
    ev({
      status: "delivered_no_receipt",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      hasTx: false,
      hasNonce: true,
      spentUnits: "1000",
      exactTransfers: 0,
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      catalogNetwork: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    }),
  );
  aside(
    ev({
      status: "delivered_no_receipt",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      hasTx: false,
      hasNonce: false,
      spentUnits: "0",
      exactTransfers: null,
      network: "eip155:42161",
    }),
  );
  notSeller(ev({ status: "delivered_no_receipt", httpStatusPaid: 200, payloadNonEmpty: false, hasNonce: true, spentUnits: "1000" }));
  notSeller(ev({ status: "delivered_no_receipt", httpStatusPaid: 200, payloadNonEmpty: true, hasTx: true, hasNonce: true, spentUnits: "1000" }));
  notSeller(ev({ status: "delivered_no_receipt", httpStatusPaid: 201, payloadNonEmpty: true, hasNonce: true, spentUnits: "1000" }));
  notSeller(ev({ status: "delivered_no_receipt", httpStatusPaid: null, payloadNonEmpty: true, hasNonce: true, spentUnits: "1000" }));
});

test("no_402・over_cap・request_error は受けそこねの対象外で売り手側にしない", () => {
  notSeller(ev({ status: "no_402", httpStatusPaid: 404 }));
  notSeller(ev({ status: "over_cap", hasNonce: false, spentUnits: "0" }));
  notSeller(ev({ status: "request_error" }));
});

test("集計は売り手側だけを数え、出品と最新の例を残す", () => {
  const report = summarizeLostSales(
    [
      {
        endpointId: "e-old",
        resourceKey: "shop.example/old",
        resourceUrl: "https://shop.example/old",
        attemptedAt: "2026-11-20T00:00:00Z",
        evidence: ev({ httpStatusPaid: 502 }),
      },
      {
        endpointId: "e-new",
        resourceKey: "shop.example/new",
        resourceUrl: "https://shop.example/new",
        attemptedAt: "2026-12-01T03:04:05Z",
        evidence: ev({ httpStatusPaid: 503 }),
      },
      {
        endpointId: "e-new",
        resourceKey: "shop.example/new",
        resourceUrl: "https://shop.example/new",
        attemptedAt: "2026-11-21T00:00:00Z",
        evidence: ev({ httpStatusPaid: 500 }),
      },
      {
        endpointId: "e-402",
        resourceKey: "shop.example/refused",
        resourceUrl: "https://shop.example/refused",
        attemptedAt: "2026-12-02T00:00:00Z",
        evidence: ev({ httpStatusPaid: 402 }),
      },
    ],
    "2026-12-12T00:00:00.000Z",
  );
  assert.equal(report.categories.length, 1);
  const cat = report.categories[0];
  assert.equal(cat?.kind, "paid_5xx");
  assert.equal(cat?.count, 3);
  assert.equal(cat?.fix, LOST_SALE_FIX.paid_5xx);
  assert.deepEqual(
    cat?.listings.map((l) => [l.endpointId, l.count]),
    [
      ["e-new", 2],
      ["e-old", 1],
    ],
  );
  assert.equal(cat?.latest.endpointId, "e-new");
  assert.equal(cat?.latest.attemptedAt, "2026-12-01T03:04:05Z");
});

test("DB の行から detail より reason を読み、fee_payer_absent にできる", () => {
  const evidence = evidenceFromDbRow({
    status: "no_eligible_accept",
    http_status_paid: null,
    error_reason: null,
    receipt_success: false,
    has_nonce: false,
    spent_units: "0",
    exact_transfers: 0,
    refusal: "fee_payer_absent",
    protocol: "mpp",
    catalog_network: "eip155:4217",
    network: null,
    declared_amount: null,
    declared_pay_to: null,
    accepts: JSON.stringify([{ amount: "1", payTo: "0x1" }]),
    payload_non_empty: null,
    has_tx: "f",
  });
  seller(evidence, "fee_payer_absent");
  assert.equal(evidence.accepts[0]?.payTo, "0x1");
});

const DELIVERED_NOTE = "Delivered; the receipt was missing, so vet402 checks the chain before counting it";

/** 監査の 5 件。整数 0。Arbitrum 3 は decided true、Solana 2 は decided false。 */
function auditDelivered(host: string, id: string, network: string, decided: boolean, at: string): LostSaleAttempt {
  return {
    endpointId: id,
    resourceKey: `${host}/body`,
    resourceUrl: `https://${host}/body`,
    attemptedAt: at,
    evidence: evidenceFromDbRow({
      status: "delivered_no_receipt",
      http_status_paid: 200,
      error_reason: null,
      receipt_success: false,
      has_nonce: true,
      spent_units: "1000",
      exact_transfers: 0,
      chain_read_decided: decided,
      refusal: null,
      protocol: null,
      catalog_network: network,
      network,
      declared_amount: null,
      declared_pay_to: null,
      accepts: null,
      payload_non_empty: true,
      has_tx: false,
    }),
  };
}

const AUDIT_DELIVERED: LostSaleAttempt[] = [
  auditDelivered("edge.goldsky.com", "gold-a", "eip155:42161", true, "2026-11-20T00:00:00Z"),
  auditDelivered("edge.goldsky.com", "gold-a", "eip155:42161", true, "2026-11-21T00:00:00Z"),
  auditDelivered("x402.asterpay.io", "aster-a", "eip155:42161", true, "2026-11-22T00:00:00Z"),
  auditDelivered("x402-api.vybenetwork.xyz", "vybe-a", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", false, "2026-11-23T00:00:00Z"),
  auditDelivered("x402-api.vybenetwork.xyz", "vybe-a", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", false, "2026-11-24T00:00:00Z"),
];

test("整数 0 の delivered_no_receipt 5 件は、Solana の decided false を含めて、どの網でも売り手の受けそこねにしない", () => {
  for (const row of AUDIT_DELIVERED) {
    const got = classifyLostSale(row.evidence);
    assert.equal(got.side, "not_counted", `${row.resourceKey} ${got.side} ${got.kind}`);
    assert.equal(got.kind, "delivered_no_receipt");
  }
  const report = summarizeLostSales(AUDIT_DELIVERED, "2026-12-12T00:00:00.000Z");
  assert.equal(report.categories.length, 0);
  assert.equal(report.notCounted.length, 1);
  const note = report.notCounted[0];
  assert.equal(note?.count, 5);
  assert.equal(note?.note, DELIVERED_NOTE);
  assert.equal("fix" in (note ?? {}), false);
  assert.deepEqual(
    note?.listings.map((l) => [l.resourceKey, l.count]),
    [
      ["edge.goldsky.com/body", 2],
      ["x402-api.vybenetwork.xyz/body", 2],
      ["x402.asterpay.io/body", 1],
    ],
  );
});

test("本文が空の delivered_no_receipt には Delivered と書かない", () => {
  const empty = evidenceFromDbRow({
    status: "delivered_no_receipt",
    http_status_paid: 200,
    has_nonce: true,
    spent_units: "1000",
    exact_transfers: 0,
    chain_read_decided: true,
    payload_non_empty: false,
    has_tx: false,
    network: "eip155:8453",
  });
  const got = classifyLostSale(empty);
  assert.equal(got.side, "not_seller");
  const report = summarizeLostSales(
    [
      {
        endpointId: "empty",
        resourceKey: "empty.example/body",
        resourceUrl: "https://empty.example/body",
        attemptedAt: "2026-11-20T00:00:00Z",
        evidence: empty,
      },
    ],
    "2026-12-12T00:00:00.000Z",
  );
  assert.equal(report.categories.length, 0);
  assert.equal(report.notCounted.length, 0);
});

test("公開の直し方は vet402 を主語にし、we と非難の語を使わない", () => {
  for (const kind of SELLER_LOST_KINDS) {
    const text = `${LOST_SALE_LABEL[kind]} ${LOST_SALE_FIX[kind]}`;
    assert.notEqual(LOST_SALE_FIX[kind], "", kind);
    assert.doesNotMatch(text, /\b(we|our|us|fraud|scam|blame|fault)\b/i, text);
    assert.doesNotMatch(text, /[;]|—|–/, text);
    assert.doesNotMatch(text, /\b(only|always|never|every|daily|all)\b/i, text);
  }
});
