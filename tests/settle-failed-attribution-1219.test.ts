// env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/settle-failed-attribution-1219.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gatewaySellerResource } from "@/lib/observatory/arc-gateway";
import {
  assertPaymentIdentifierBuildable,
  assertPaymentIdentifierPatternReachable,
  buildPaymentIdentifierId,
  idMatchesSafeSellerPaymentIdPattern,
  paymentIdentifierFromChallenge,
  paymentIdentifierIdPatternOnChallenge,
  paymentIdentifierRequiredOnChallenge,
} from "@/lib/observatory/payment-signature-shape";
import {
  alignAuthorizationToAcceptAmount,
  BASE_USDC,
  buildAuthorization,
  encodePaymentHeader,
  type ChallengeAccept,
} from "@/lib/observatory/x402-payer";
import { classifyRow, type SellerRowFacts } from "@/lib/sellers/fix-modes";
import {
  paidAnswerIndicatesVet402PaymentShapeError,
  paymentEnvelopeFactsIncomplete,
} from "@/lib/sellers/payment-shape-classification";

const BASE_ACCEPT: ChallengeAccept = {
  scheme: "exact",
  network: "eip155:8453",
  amount: "10000",
  asset: BASE_USDC,
  payTo: `0x${"22".repeat(20)}`,
  maxTimeoutSeconds: 300,
};

const PAYER = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";
const TX = `0x${"ab".repeat(32)}`;

function proven(meta: Record<string, unknown>, over: Partial<SellerRowFacts> = {}): SellerRowFacts {
  return {
    endpointId: "ep-settle-1219",
    status: "settle_failed",
    httpStatusPaid: 402,
    txHash: null,
    attemptedAt: "2026-12-06T00:01:10Z",
    network: "eip155:8453",
    method: "POST",
    meta: { requestBody: "declared", requestQuery: "empty", ...meta },
    schema: { properties: { input: { properties: { body: { type: "object" } } } } },
    declaredInput: { body: "declared", query: "empty" },
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    amountUnits: "10000",
    payTo: `0x${"11".repeat(20)}`,
    asset: BASE_USDC,
    payer: PAYER,
    declaresHeaders: false,
    pathTemplate: false,
    listingMaxTimeoutSeconds: 300,
    authNonce: "0xdeadbeef",
    ...over,
  };
}

test("F: gateway-402 production 402 echoes short resource in PAYMENT-SIGNATURE", () => {
  const resourceUrl = "https://translate.google.gateway-402.com/v3/projects/test:detectLanguage";
  const sellerResource = { url: "translate", description: "detect language" };
  const b64 = Buffer.from(
    JSON.stringify({ x402Version: 2, resource: sellerResource, accepts: [BASE_ACCEPT] }),
  ).toString("base64");
  const headers = new Headers({ "PAYMENT-REQUIRED": b64 });
  assert.deepEqual(gatewaySellerResource({ bodyText: "{}", headers }), sellerResource);
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  });
  const { headerValue } = encodePaymentHeader({
    x402Version: 2,
    accept: BASE_ACCEPT,
    payload: { signature: "0xsig", authorization },
    resourceUrl,
    resource: sellerResource,
  });
  const body = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as { resource: unknown };
  assert.deepEqual(body.resource, sellerResource);
});

const BIRDEYE_PAYMENT_ID_PATTERN = "^pay_[a-zA-Z0-9_-]{10,120}$";

function birdeyeChallengeDoc(over: {
  pattern?: string | null;
  required?: boolean;
} = {}): { doc: Record<string, unknown>; headers: Headers } {
  const paymentIdentifierExt: Record<string, unknown> = {
    info: { required: over.required ?? true },
  };
  if (over.pattern !== null) {
    paymentIdentifierExt.schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: {
          type: "string",
          pattern: over.pattern ?? BIRDEYE_PAYMENT_ID_PATTERN,
        },
      },
    };
  }
  const doc = {
    x402Version: 2,
    resource: { url: "https://public-api.birdeye.so/x402/defi/v3/ohlcv" },
    accepts: [BASE_ACCEPT],
    extensions: { "payment-identifier": paymentIdentifierExt },
  };
  const headers = new Headers({
    "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64"),
  });
  return { doc, headers };
}

test("B: Birdeye-style 402 requires payment-identifier on PAYMENT-SIGNATURE", () => {
  const { headers } = birdeyeChallengeDoc();
  const challenge = { bodyText: "", headers };
  assert.equal(paymentIdentifierRequiredOnChallenge(challenge), true);
  const sellerPattern = paymentIdentifierIdPatternOnChallenge(challenge);
  assert.ok(sellerPattern);
  assert.equal(idMatchesSafeSellerPaymentIdPattern("pay_abcdefghij", sellerPattern!), true);
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
  });
  const material = authorization.nonce.replace(/^0x/i, "");
  const id = assertPaymentIdentifierBuildable(material, challenge);
  assert.match(id, new RegExp(BIRDEYE_PAYMENT_ID_PATTERN));
  assert.ok(id.startsWith("pay_"));
  const ext = paymentIdentifierFromChallenge(material, challenge);
  const { headerValue } = encodePaymentHeader({
    x402Version: 2,
    accept: BASE_ACCEPT,
    payload: { signature: "0xsig", authorization },
    resourceUrl: "https://public-api.birdeye.so/x402/defi/v3/ohlcv",
    extensions: ext,
  });
  const body = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as {
    extensions: Record<string, { info: { id: string } }>;
  };
  assert.match(body.extensions["payment-identifier"].info.id, new RegExp(BIRDEYE_PAYMENT_ID_PATTERN));
});

test("payment-identifier: impossible seller pattern stops before extensions", () => {
  const { headers } = birdeyeChallengeDoc({ pattern: "^x{3}$" });
  const challenge = { bodyText: "", headers };
  assert.throws(
    () => assertPaymentIdentifierBuildable("abcd".repeat(8), challenge),
    /payment_identifier_id_pattern/,
  );
});

test("B: Birdeye pattern with minLength 16 accepts pay_-prefixed nonce id", () => {
  const paymentIdentifierExt: Record<string, unknown> = {
    info: { required: true },
    schema: {
      properties: {
        id: {
          type: "string",
          pattern: BIRDEYE_PAYMENT_ID_PATTERN,
          minLength: 16,
        },
      },
    },
  };
  const doc = {
    x402Version: 2,
    resource: { url: "https://public-api.birdeye.so/x402/defi/v3/ohlcv" },
    accepts: [BASE_ACCEPT],
    extensions: { "payment-identifier": paymentIdentifierExt },
  };
  const headers = new Headers({
    "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64"),
  });
  const challenge = { bodyText: "", headers };
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
  });
  const material = authorization.nonce.replace(/^0x/i, "");
  const id = assertPaymentIdentifierBuildable(material, challenge);
  assert.ok(id.length >= 16);
  assert.ok(id.startsWith("pay_"));
  const spec = paymentIdentifierIdPatternOnChallenge(challenge);
  assert.ok(spec);
  assert.equal(idMatchesSafeSellerPaymentIdPattern(id, spec!, { minLength: 16 }), true);
});

test("高1: nested-quantifier seller pattern is refused in 1ms before signing", () => {
  const challenge = { bodyText: "", headers: birdeyeChallengeDoc({ pattern: "^(([0-9a-f]+)+)+z$" }).headers };
  const t0 = performance.now();
  assert.throws(
    () => assertPaymentIdentifierBuildable("a".repeat(64), challenge),
    /payment_identifier_id_pattern/,
  );
  assert.throws(() => assertPaymentIdentifierPatternReachable(challenge), /payment_identifier_id_pattern/);
  assert.ok(performance.now() - t0 < 1, "unsafe pattern must not be executed as RegExp");
});

test("G: authorization value matches accept.amount in the EVM header envelope", () => {
  const accept = { ...BASE_ACCEPT, amount: "103000" };
  const authorization = alignAuthorizationToAcceptAmount(
    buildAuthorization({
      from: PAYER,
      to: accept.payTo,
      value: "18000",
      nowSec: 1_735_344_000,
    }),
    accept.amount,
  );
  assert.equal(authorization.value, "103000");
  const { headerValue } = encodePaymentHeader({
    x402Version: 2,
    accept,
    payload: { signature: "0xsig", authorization },
    resourceUrl: "https://agent402.tools/api/weather-risk-brief",
  });
  const body = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as {
    accepted: { amount: string };
    payload: { authorization: { value: string } };
  };
  assert.equal(body.payload.authorization.value, "103000");
  assert.equal(body.accepted.amount, "103000");
});

test("公開分類: vet402 支払い形の誤りは seller に入らない", () => {
  const resourceMismatch = proven({
    bodyHead: `{"error":"verification_failed","message":"Resource mismatch: expected translate, got https://translate.google.gateway-402.com/v3/projects/test:detectLanguage"}`,
  });
  const birdeye = proven(
    {
      bodyHead: `{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}`,
    },
    { httpStatusPaid: 400 },
  );
  const amountLow = proven({
    bodyHead: `{"reason":"amount-below-price","hint":"The authorization pays 18000 but this route quotes 103000 on eip155:5042."}`,
  });
  for (const row of [resourceMismatch, birdeye, amountLow]) {
    const c = classifyRow(row);
    assert.ok(c.mode);
    assert.equal(c.mode.key, "payment_payload_shape", row.meta?.bodyHead as string);
    assert.equal(c.bucket, "vet402");
  }
  const echoedStillSeller: SellerRowFacts = {
    ...proven({}, { attemptedAt: "2026-12-20T00:00:00Z", method: "GET" }),
    schema: null,
    declaredInput: null,
    meta: {
      requestBody: "none",
      requestQuery: "empty",
      bodyHead: `{"error":"verification_failed","message":"Resource mismatch: expected translate, got https://example.com"}`,
      paymentShape: { paymentResourceEchoed: true, paymentIdentifierSent: false },
    },
  };
  const sellerRefused = classifyRow(echoedStillSeller);
  assert.ok(sellerRefused.mode);
  assert.equal(sellerRefused.mode.key, "payment_refused");
  assert.equal(sellerRefused.bucket, "seller");
});

test("公開分類: 封筒不完全の記録がある拒否は vet402 側", () => {
  const row = proven(
    {
      bodyHead: '{"error":"other"}',
      paymentShape: {
        paymentIdentifierRequired: true,
        paymentIdentifierSent: false,
        paymentResourceDeclared: false,
        paymentResourceEchoed: false,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 402 },
  );
  assert.equal(paymentEnvelopeFactsIncomplete(row.meta), true);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_payload_shape");
  assert.equal(c.bucket, "vet402");
});

test("中1: identifier already sent but seller still says required → seller", () => {
  const row = proven(
    {
      bodyHead: `{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}`,
      paymentShape: { paymentIdentifierSent: true, paymentResourceEchoed: false, paymentAmountAligned: false },
    },
    { httpStatusPaid: 400 },
  );
  assert.equal(paidAnswerIndicatesVet402PaymentShapeError(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_payload_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("公開分類: 売り手 5xx は従来どおり seller 側", () => {
  const row = proven({ bodyHead: '{"error":"internal"}' }, { httpStatusPaid: 503 });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "server_error_paid");
  assert.equal(c.bucket, "seller");
});

test("l1-runner: EVM PAYMENT-SIGNATURE passes seller 402 resource on v2", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const idx = src.indexOf("alignAuthorizationToAcceptAmount(");
  assert.ok(idx > 0);
  const evmBlock = src.slice(idx, idx + 2200);
  assert.match(evmBlock, /evmSeller402Resource/);
  assert.match(evmBlock, /paymentIdentifierFromChallenge/);
});