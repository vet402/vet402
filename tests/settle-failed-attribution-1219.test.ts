// env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/settle-failed-attribution-1219.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  GATEWAY_RESOURCE_MAX_BYTES,
  gatewaySellerResource,
  sellerResourceForPaymentShape,
} from "@/lib/observatory/arc-gateway";
import {
  assertPaymentIdentifierBuildable,
  assertPaymentIdentifierPatternReachable,
  buildPaymentIdentifierId,
  declaredPaymentResourceUrl,
  paymentResourceDeclaredUnusable,
  paymentResourceDeclaredOnChallenge,
  paymentResourceShapeFlags,
  evmV2PaymentSignatureResource,
  idMatchesSafeSellerPaymentIdPattern,
  parseSafeSellerPaymentIdPattern,
  paymentIdentifierFromChallenge,
  paymentHeaderWithChallengeIdentifier,
  resolvePaymentResourceUrl,
  paymentIdentifierIdPatternOnChallenge,
  paymentIdentifierRequiredOnChallenge,
  paymentShapeFromSentHeader,
  paymentShapeMetaForEvmSignedHeader,
} from "@/lib/observatory/payment-signature-shape";
import {
  alignAuthorizationToAcceptAmount,
  BASE_USDC,
  buildAuthorization,
  encodePaymentHeader,
  type ChallengeAccept,
} from "@/lib/observatory/x402-payer";
import {
  classifyRow,
  fixMode,
  modeKeyBeforeSellerEnvelopeOutlet,
  type SellerRowFacts,
} from "@/lib/sellers/fix-modes";
import { heldReasonOf } from "@/lib/observatory/delivery";
import { paidAnswerNamesInputError } from "@/lib/sellers/seller-fixable-input";
import {
  alignedUrlRefusalKeepsTraditionalClass,
  paidAnswerIndicatesClearSellerRefusal,
  paymentEnvelopeFactsIncomplete,
  paymentEnvelopeFlagsAlignedOnRow,
  paymentEnvelopeJudgementOnRow,
  paymentResourceEchoedMismatchOnRow,
  paymentVet402EnvelopeMismatchOnRow,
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

function decodePaymentResource(headerValue: string): unknown {
  return (JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as { resource: unknown }).resource;
}

function encodeWithSellerResource(
  resourceUrl: string,
  sellerResource: Record<string, unknown> | null,
  authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  }),
) {
  const resource = evmV2PaymentSignatureResource({ resourceUrl, sellerResource });
  return encodePaymentHeader({
    x402Version: 2,
    accept: BASE_ACCEPT,
    payload: { signature: "0xsig", authorization },
    resourceUrl,
    ...(resource ? { resource } : {}),
  });
}

test("F: gateway-402 production 402 short resource.url is not an http(s) declaration", () => {
  const resourceUrl = "https://translate.google.gateway-402.com/v3/projects/test:detectLanguage";
  const sellerResource = { url: "translate", description: "detect language" };
  const b64 = Buffer.from(
    JSON.stringify({ x402Version: 2, resource: sellerResource, accepts: [BASE_ACCEPT] }),
  ).toString("base64");
  const headers = new Headers({ "PAYMENT-REQUIRED": b64 });
  assert.deepEqual(gatewaySellerResource({ bodyText: "{}", headers }), sellerResource);
  const { headerValue } = encodeWithSellerResource(resourceUrl, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: resourceUrl }));
});

test("高1: 402 resource.url matches candidate url keeps traditional { url } bytes", () => {
  const resourceUrl = "https://seller.example/task";
  const sellerResource = { url: resourceUrl, description: "weather", mimeType: "application/json" };
  const headers = new Headers({
    "PAYMENT-REQUIRED": Buffer.from(
      JSON.stringify({ x402Version: 2, resource: sellerResource, accepts: [BASE_ACCEPT] }),
    ).toString("base64"),
  });
  assert.deepEqual(gatewaySellerResource({ bodyText: "{}", headers }), sellerResource);
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  });
  const aligned = encodeWithSellerResource(resourceUrl, sellerResource, authorization);
  const traditional = encodePaymentHeader({
    x402Version: 2,
    accept: BASE_ACCEPT,
    payload: { signature: "0xsig", authorization },
    resourceUrl,
  });
  assert.equal(aligned.headerValue, traditional.headerValue);
  assert.equal(JSON.stringify(decodePaymentResource(aligned.headerValue)), JSON.stringify({ url: resourceUrl }));
});

test("高1: 402 resource.url different from candidate url aligns declared url only", () => {
  const resourceUrl = "https://seller.example/task";
  const sellerResource = { url: "https://other.example/declared", description: "weather", mimeType: "application/json" };
  const { headerValue } = encodeWithSellerResource(resourceUrl, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: "https://other.example/declared" }));
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl,
  });
  assert.equal(observed.paymentResourceUrlAligned, true);
  assert.equal(observed.paymentResourceEchoed, true);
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

test("高1: safe id pattern char classes agree with RegExp on generated strings", () => {
  const rejects = ["^pre[z-a]{1}$", "^x[9-_]{1}$"];
  for (const raw of rejects) {
    assert.equal(parseSafeSellerPaymentIdPattern(raw), null, raw);
  }
  const accepted = [
    BIRDEYE_PAYMENT_ID_PATTERN,
    "^id[-a-z]{2,4}$",
    "^id[a-z\\-0-9]{2,4}$",
    "^tok[a-zA-Z0-9_-]{1,12}$",
    "^[a-zA-Z0-9_-]+$",
    "^pay_[a-zA-Z0-9_-]*$",
  ];
  const boundary = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
  for (const raw of accepted) {
    const spec = parseSafeSellerPaymentIdPattern(raw);
    assert.ok(spec, raw);
    const re = new RegExp(raw);
    for (let n = 0; n < 240; n++) {
      const span = spec.maxSuffix - spec.minSuffix + 1;
      const len = spec.minSuffix + (n % span);
      let suffix = "";
      for (let i = 0; i < len; i++) suffix += boundary[(n + i) % boundary.length]!;
      const sampleId: string = spec.prefix + suffix;
      assert.equal(
        idMatchesSafeSellerPaymentIdPattern(sampleId, spec),
        re.test(sampleId),
        `${raw} ${sampleId}`,
      );
    }
  }
});

test("payment-identifier: unparseable seller pattern falls back to default id shape", () => {
  const { headers } = birdeyeChallengeDoc({ pattern: "^x{3}$" });
  const challenge = { bodyText: "", headers };
  const id = assertPaymentIdentifierBuildable("abcd".repeat(8), challenge);
  assert.ok(id.startsWith("pay_"));
  assert.doesNotThrow(() => assertPaymentIdentifierPatternReachable(challenge));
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

test("高1: nested-quantifier seller pattern falls back without blocking purchase", () => {
  const challenge = { bodyText: "", headers: birdeyeChallengeDoc({ pattern: "^(([0-9a-f]+)+)+z$" }).headers };
  const id = assertPaymentIdentifierBuildable("a".repeat(64), challenge);
  assert.ok(id.length >= 16);
  assert.doesNotThrow(() => assertPaymentIdentifierPatternReachable(challenge));
});

test("中3 r22: + quantifier id pattern with minLength builds without pre-sign skip", () => {
  const paymentIdentifierExt: Record<string, unknown> = {
    info: { required: true },
    schema: {
      properties: {
        id: {
          type: "string",
          pattern: "^[a-zA-Z0-9_-]+$",
          minLength: 16,
          maxLength: 128,
        },
      },
    },
  };
  const doc = {
    x402Version: 2,
    resource: { url: "https://seller.example/task" },
    accepts: [BASE_ACCEPT],
    extensions: { "payment-identifier": paymentIdentifierExt },
  };
  const headers = new Headers({
    "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64"),
  });
  const challenge = { bodyText: "", headers };
  const spec = parseSafeSellerPaymentIdPattern("^[a-zA-Z0-9_-]+$");
  assert.ok(spec);
  const material = "f".repeat(32);
  const id = assertPaymentIdentifierBuildable(material, challenge);
  assert.ok(id.length >= 16 && id.length <= 128);
  assert.equal(idMatchesSafeSellerPaymentIdPattern(id, spec!, { minLength: 16, maxLength: 128 }), true);
  const src = l1RunnerSource();
  const commitAt = fundsCommitIndex(src);
  const beforeCommit = src.slice(Math.max(0, commitAt - 2200), commitAt);
  assert.match(beforeCommit, /assertPaymentIdentifierBuildable\(/);
  assert.match(beforeCommit, /evmNeedsPaymentIdentifier/);
});

test("高1 r22: undecodable header or non-string amount leaves paymentAmountAligned null", () => {
  const resourceUrl = CANDIDATE_RESOURCE_URL;
  const sellerResource = { url: resourceUrl };
  const baseInput = {
    header: { headerName: "PAYMENT-SIGNATURE", headerValue: "" },
    sellerResource,
    resourceUrl,
    challengeAcceptAmount: BASE_ACCEPT.amount,
  };
  for (const headerValue of ["e30=", "!!!not-base64!!!"]) {
    const observed = paymentShapeFromSentHeader({ ...baseInput, header: { headerName: "PAYMENT-SIGNATURE", headerValue } });
    assert.equal(observed.paymentAmountAligned, null);
    const classified = classifyRow(
      unpaid402SellerRow({
        bodyHead: '{"error":"invalid_signature"}',
        paymentShape: { paymentIdentifierRequired: false, paymentResourceDeclared: false, ...observed },
      }),
    );
    assert.notEqual(classified.mode?.key, "payment_envelope_shape");
    assert.equal(paymentVet402EnvelopeMismatchOnRow({ paymentShape: observed }), false);
  }
  const numericValueHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { amount: "1000" },
      payload: { signature: "0xsig", authorization: { value: 10_000 } },
    }),
  ).toString("base64");
  const numericObserved = paymentShapeFromSentHeader({
    ...baseInput,
    header: { headerName: "PAYMENT-SIGNATURE", headerValue: numericValueHeader },
  });
  assert.equal(numericObserved.paymentAmountAligned, null);
  assert.equal(paymentVet402EnvelopeMismatchOnRow({ paymentShape: numericObserved }), false);
});

test("中2 r22: amount aligned compares 402 accept.amount to sent authorization.value", () => {
  const resourceUrl = CANDIDATE_RESOURCE_URL;
  const sellerResource = { url: resourceUrl };
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: "1000",
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  });
  const acceptOnWire = { ...BASE_ACCEPT, amount: "1000" };
  const { headerValue } = encodePaymentHeader({
    x402Version: 2,
    accept: acceptOnWire,
    payload: { signature: "0xsig", authorization },
    resourceUrl,
  });
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl,
    challengeAcceptAmount: "2000",
  });
  assert.equal(observed.paymentAmountAligned, false);
  assert.equal(paymentVet402EnvelopeMismatchOnRow({ paymentShape: observed }), true);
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

test("公開分類: 記録の無い過去行は従来どおりで、echo 済み mismatch は seller", () => {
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
    assert.notEqual(c.mode.key, "payment_envelope_shape", row.meta?.bodyHead as string);
    assert.notEqual(c.bucket, "vet402");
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
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("中1: identifier already sent but seller still says required → seller", () => {
  const row = proven(
    {
      bodyHead: `{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}`,
      paymentShape: {
        paymentIdentifierSent: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 400 },
  );
  assert.equal(paymentEnvelopeFlagsAlignedOnRow(row.meta), true);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("公開分類: 売り手 5xx は従来どおり seller 側", () => {
  const row = proven({ bodyHead: '{"error":"internal"}' }, { httpStatusPaid: 503 });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "server_error_paid");
  assert.equal(c.bucket, "seller");
});

test("表7: aligned URL unpaid 400 invalid_payload stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"invalid_payload"}',
      paymentShape: {
        paymentResourceDeclared: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentIdentifierSent: false,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表5: aligned resource refusal 503 stays traditional seller", () => {
  const row = proven(
    {
      bodyHead: '{"error":"internal"}',
      paymentShape: {
        paymentResourceDeclared: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentIdentifierSent: false,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 503 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "server_error_paid");
  assert.equal(c.bucket, "seller");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("高1: unaligned purchase 503 stays seller", () => {
  const row = proven(
    {
      bodyHead: '{"error":"internal"}',
      paymentShape: {
        paymentResourceDeclared: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: false,
        paymentIdentifierSent: false,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 503 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "server_error_paid");
  assert.equal(c.bucket, "seller");
});

test("中2: bad_input with amount English is not vet402 payment shape", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
    },
    { httpStatusPaid: 400 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

const ALIGNED_SHAPE = {
  paymentResourceDeclared: true,
  paymentResourceEchoed: true,
  paymentResourceUrlAligned: true,
  paymentIdentifierSent: true,
  paymentAmountAligned: true,
};

test("表1: settled aligned 400 with tx stays traditional settled_then_rejected", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"query missing"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { status: "settled", txHash: TX, httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.held, "settled_4xx");
  assert.equal(c.mode.key, "settled_then_rejected");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表1: named tx on settle_failed aligned 400 stays traditional other", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"query missing"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { status: "settle_failed", txHash: TX, httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "other");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表2: unpaid aligned identifier already sent but required is not vet402", () => {
  const row = proven(
    {
      bodyHead: `{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}`,
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 400 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表3: unpaid aligned bad_input amount English with declared amount stays traditional", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 400 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表7: unpaid aligned 400 invalid_payload stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"invalid_payload"}',
      paymentShape: { ...ALIGNED_SHAPE, paymentIdentifierSent: false },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表7: unpaid aligned 402 invalid_payload stays traditional refused_changed_request", () => {
  const row = proven(
    {
      bodyHead: '{"error":"invalid_payload"}',
      paymentShape: { ...ALIGNED_SHAPE, paymentIdentifierSent: false },
    },
    { httpStatusPaid: 402 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_changed_request");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表7: unpaid aligned 422 invalid_payload stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"invalid_payload"}',
      paymentShape: { ...ALIGNED_SHAPE, paymentIdentifierSent: false },
    },
    { httpStatusPaid: 422 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表5: unpaid aligned 404 stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"not_found"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 404 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("表5: unpaid aligned 410 stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"gone"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 410 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表5: unpaid aligned 429 stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"rate"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 429 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("表6: unaligned unpaid 400 invalid_payload stays traditional", () => {
  const row = proven(
    {
      bodyHead: '{"error":"invalid_payload"}',
      paymentShape: { ...ALIGNED_SHAPE, paymentResourceUrlAligned: false, paymentIdentifierSent: false },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("低1: truncated amount English without paymentShape is not vet402", () => {
  const meta = {
    bodyHead: '{"message":"authorization pays 18000 but this route quotes 103000"',
  };
  assert.equal(paymentVet402EnvelopeMismatchOnRow(meta), false);
  const row = proven(meta, { httpStatusPaid: 400 });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("表5: truncated amount English with recorded unaligned amount is vet402", () => {
  const row = proven(
    {
      bodyHead: '{"message":"authorization pays 18000 but this route quotes 103000"',
      paymentShape: { paymentAmountAligned: false },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("表1: HTTP 200 with incomplete envelope stays traditional", () => {
  const row = proven(
    {
      bodyHead: '{"ok":true}',
      paymentShape: {
        paymentIdentifierRequired: false,
        paymentIdentifierSent: false,
        paymentResourceDeclared: true,
        paymentResourceEchoed: false,
        paymentAmountAligned: false,
        paymentResourceUrlAligned: false,
      },
    },
    { status: "settled", txHash: TX, httpStatusPaid: 200, payloadNonEmpty: false },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

function unpaid402SellerRow(meta: Record<string, unknown>): SellerRowFacts {
  return {
    ...proven({}, { attemptedAt: "2026-12-20T00:00:00Z", method: "GET", httpStatusPaid: 402 }),
    schema: null,
    declaredInput: null,
    meta: { requestBody: "none", requestQuery: "empty", ...meta },
  };
}

test("表2: unpaid 402 identifier already sent but required is seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: `{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}`,
    paymentShape: ALIGNED_SHAPE,
  });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_refused");
  assert.equal(c.bucket, "seller");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("表3: unpaid echoed resource mismatch stays seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: `{"error":"verification_failed","message":"Resource mismatch: expected translate, got translate"}`,
    paymentShape: ALIGNED_SHAPE,
  });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_refused");
  assert.equal(c.bucket, "seller");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("表4: unpaid aligned amount English with declared amount is seller on 402", () => {
  const row = unpaid402SellerRow({
    bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
    paymentShape: ALIGNED_SHAPE,
  });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_refused");
  assert.equal(c.bucket, "seller");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("表5: unpaid amount English with amount aligned false is vet402 even for bad_input", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
      paymentShape: { ...ALIGNED_SHAPE, paymentAmountAligned: false },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("表8: unpaid unaligned 402 without envelope flags stays traditional seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: '{"error":"invalid_payload"}',
  });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_refused");
  assert.equal(c.bucket, "seller");
});

test("表6: unpaid incomplete envelope stays vet402", () => {
  const row = proven(
    {
      bodyHead: '{"error":"other"}',
      paymentShape: {
        paymentIdentifierRequired: true,
        paymentIdentifierSent: false,
        paymentResourceDeclared: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentAmountAligned: true,
      },
    },
    { httpStatusPaid: 402 },
  );
  assert.equal(paymentEnvelopeFactsIncomplete(row.meta), true);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("再現1: translate echoed mismatch with aligned URL is seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: `{"error":"verification_failed","message":"Resource mismatch: expected translate, got translate"}`,
    paymentShape: {
      paymentResourceDeclared: true,
      paymentResourceEchoed: true,
      paymentResourceUrlAligned: true,
      paymentIdentifierSent: false,
      paymentAmountAligned: true,
    },
  });
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_refused");
  assert.equal(c.bucket, "seller");
});

const ALIGNED_URL_CLASS_CASES: {
  name: string;
  bodyHead: string;
  traditionalSeller: boolean;
}[] = [
  {
    name: "invalid_signature on 402",
    bodyHead: '{"error":"invalid_signature","message":"signature verification failed"}',
    traditionalSeller: true,
  },
  {
    name: "invalid_payload stays traditional seller on unpaid 402",
    bodyHead: '{"error":"invalid_payload"}',
    traditionalSeller: true,
  },
  {
    name: "bad_input amount English with aligned amount stays seller",
    bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
    traditionalSeller: true,
  },
  {
    name: "bad_input query missing stays traditional seller on unpaid 402",
    bodyHead: '{"error":"bad_input","message":"query missing"}',
    traditionalSeller: true,
  },
];

for (const row of ALIGNED_URL_CLASS_CASES) {
  test(`中2: aligned URL 400/402/422 body drives seller vs unsorted — ${row.name}`, () => {
    const meta = { bodyHead: row.bodyHead, paymentShape: ALIGNED_SHAPE };
    if (row.bodyHead.includes("invalid_signature") || row.bodyHead.includes("authorization pays")) {
      assert.equal(alignedUrlRefusalKeepsTraditionalClass(meta), true);
      assert.equal(paidAnswerIndicatesClearSellerRefusal(meta), true);
    }
    const sellerRow = unpaid402SellerRow(meta);
    const c = classifyRow(sellerRow);
    assert.ok(c.mode);
    if (row.traditionalSeller) {
      assert.equal(c.mode.key, "payment_refused");
      assert.equal(c.bucket, "seller");
    } else {
      assert.equal(c.bucket, "unsorted");
      assert.notEqual(c.bucket, "seller");
    }
    assert.notEqual(c.mode.key, "payment_envelope_shape");
  });
}

test("再現2: unpaid aligned query missing stays traditional refused_no_charge", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"query missing"}',
      paymentShape: ALIGNED_SHAPE,
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "refused_no_charge");
  assert.equal(c.bucket, "unsorted");
  assert.notEqual(c.bucket, "vet402");
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("再現3: bad_input amount English with amount aligned false is vet402", () => {
  const row = proven(
    {
      bodyHead: '{"error":"bad_input","message":"authorization pays 18000 but this route quotes 103000"}',
      paymentShape: {
        paymentResourceDeclared: true,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentIdentifierSent: false,
        paymentAmountAligned: false,
      },
    },
    { httpStatusPaid: 400 },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("中2: settled HTTP 200 decode-miss envelope is not payment_envelope_shape", () => {
  const row = proven(
    {
      bodyHead: "",
      paymentShape: {
        paymentIdentifierRequired: false,
        paymentIdentifierSent: false,
        paymentResourceDeclared: true,
        paymentResourceEchoed: false,
        paymentAmountAligned: null,
        paymentResourceUrlAligned: false,
      },
    },
    { status: "settled", txHash: TX, httpStatusPaid: 200, payloadNonEmpty: false },
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
  assert.notEqual(c.bucket, "vet402");
});

test("中1: identifier buildability is checked before funds commit and a stop is not spent", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const commitAt = src.indexOf("else payerFunds.commit(payerChain, payerOwner, amount);");
  const assertAt = src.indexOf("assertPaymentIdentifierBuildable(");
  assert.ok(commitAt > 0);
  assert.ok(assertAt > 0);
  assert.ok(assertAt < commitAt, "pre-sign identifier check must run before funds commit");
  const beforeCommit = src.slice(Math.max(0, commitAt - 1800), commitAt);
  assert.match(beforeCommit, /assertPaymentIdentifierBuildable\(/);
  assert.match(beforeCommit, /spent:\s*0n/);
  const tryAt = src.indexOf("try {\n    // Sign — from here on the money is live");
  assert.ok(tryAt > commitAt);
  const tryHead = src.slice(tryAt, tryAt + 2500);
  assert.doesNotMatch(tryHead, /assertPaymentIdentifierBuildable\(/);
});

test("l1-runner: EVM PAYMENT-SIGNATURE aligns resource url only when it differs", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const commitAt = src.indexOf("else payerFunds.commit(payerChain, payerOwner, amount);");
  assert.ok(commitAt > 0);
  const idx = src.indexOf("const builtAuthorization = buildAuthorization({", commitAt);
  assert.ok(idx > commitAt);
  const evmBlock = src.slice(idx, idx + 3600);
  assert.match(evmBlock, /evmV2PaymentSignatureResource/);
  assert.doesNotMatch(evmBlock, /resource:\s*evmSeller402Resource/);
  assert.match(evmBlock, /paymentIdentifierFromChallenge/);
  assert.match(evmBlock, /paymentShapeMetaForEvmSignedHeader\(/);
});

function l1RunnerSource(): string {
  return readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
}

function fundsCommitIndex(src: string): number {
  const commitAt = src.indexOf("else payerFunds.commit(payerChain, payerOwner, amount);");
  assert.ok(commitAt > 0);
  return commitAt;
}

function identifierRequiredAuthorizationNowSec(src: string): "before_commit" | "at_sign" {
  const commitAt = fundsCommitIndex(src);
  const beforeCommit = src.slice(0, commitAt);
  const identAt = beforeCommit.lastIndexOf("evmNeedsPaymentIdentifier");
  assert.ok(identAt > 0);
  const identBeforeCommit = beforeCommit.slice(identAt);
  if (/buildAuthorization\(/.test(identBeforeCommit) && /nowSec:\s*Math\.floor\(Date\.now\(\) \/ 1000\)/.test(identBeforeCommit)) {
    return "before_commit";
  }
  const afterCommit = src.slice(commitAt);
  const signAt = afterCommit.indexOf("signX402Payment(");
  assert.ok(signAt > 0);
  const signHead = afterCommit.slice(0, signAt);
  assert.match(signHead, /buildAuthorization\(/);
  assert.match(signHead, /nowSec:\s*Math\.floor\(Date\.now\(\) \/ 1000\)/);
  return "at_sign";
}

test("低1: payment-identifier required path with maxTimeoutSeconds 5 and a 6s funds commit keeps validBefore after sign time", () => {
  const src = l1RunnerSource();
  const nowSecAt = identifierRequiredAuthorizationNowSec(src);
  const maxTimeoutSeconds = 5;
  const commitWaitSeconds = 6;
  const commitStartedAt = 1_735_344_000;
  const signedAt = commitStartedAt + commitWaitSeconds;
  const nowSec = nowSecAt === "before_commit" ? commitStartedAt : signedAt;
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec,
    maxTimeoutSeconds,
  });
  const validBefore = Number(authorization.validBefore);
  const fresh = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: signedAt,
    maxTimeoutSeconds,
  });
  assert.equal(nowSecAt, "at_sign");
  assert.ok(validBefore > signedAt, "must not sign an expired authorization");
  assert.equal(validBefore, Number(fresh.validBefore));
  assert.equal(validBefore - signedAt, Number(fresh.validBefore) - signedAt);
});

test("低1: parsed pattern that cannot fit material still stops before funds commit", () => {
  const { headers } = birdeyeChallengeDoc({ pattern: "^x[a-f]{1,2}$" });
  const challenge = { bodyText: "", headers };
  assert.throws(
    () => assertPaymentIdentifierBuildable("abcd".repeat(8), challenge),
    /payment_identifier_id_pattern/,
  );
  const src = l1RunnerSource();
  const commitAt = fundsCommitIndex(src);
  const assertAt = src.indexOf("assertPaymentIdentifierBuildable(");
  assert.ok(assertAt > 0);
  assert.ok(assertAt < commitAt, "pattern mismatch must stop before funds commit");
  const beforeCommit = src.slice(Math.max(0, commitAt - 1800), commitAt);
  assert.match(beforeCommit, /assertPaymentIdentifierBuildable\(/);
  assert.match(beforeCommit, /payment_identifier_unbuildable/);
  assert.match(beforeCommit, /spent:\s*0n/);
});

const CANDIDATE_RESOURCE_URL = "https://seller.example/task";
const RESOURCE_MISMATCH_EMPTY_URL_BODY =
  '{"error":"verification_failed","message":"Resource mismatch: expected https://seller.example/task, got "}';

const UNDECLARED_RESOURCE_URLS: { name: string; url: string; noCandidateOnly?: boolean }[] = [
  { name: "empty", url: "" },
  { name: "space", url: " " },
  { name: "nul", url: "\u0000" },
  { name: "https with trailing nul", url: "https://seller.example/task\u0000" },
  { name: "ftp", url: "ftp://x" },
  { name: "slash relative without candidate", url: "/relative", noCandidateOnly: true },
  { name: "relative path", url: "relative/path" },
  { name: "userinfo", url: "https://user:pass@seller.example/task" },
  { name: "protocol-relative", url: "//other.example/path" },
];

for (const row of UNDECLARED_RESOURCE_URLS) {
  test(`宣言 URL ではない resource.url は未宣言: ${row.name}`, () => {
    const sellerResource = { url: row.url, mimeType: "application/json" };
    assert.equal(declaredPaymentResourceUrl(sellerResource), null);
    if (row.noCandidateOnly) return;
    assert.equal(evmV2PaymentSignatureResource({ resourceUrl: CANDIDATE_RESOURCE_URL, sellerResource }), undefined);
    const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, sellerResource);
    assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: CANDIDATE_RESOURCE_URL }));
    const observed = paymentShapeFromSentHeader({
      header: { headerName: "PAYMENT-SIGNATURE", headerValue },
      sellerResource,
      resourceUrl: CANDIDATE_RESOURCE_URL,
    });
    assert.equal(observed.paymentResourceEchoed, false);
    assert.equal(observed.paymentResourceUrlAligned, false);
    const classified = classifyRow(
      unpaid402SellerRow({
        bodyHead: RESOURCE_MISMATCH_EMPTY_URL_BODY,
        paymentShape: {
          paymentIdentifierRequired: false,
          paymentResourceDeclared: true,
          paymentResourceDeclaredUnusable: true,
          ...observed,
        },
      }),
    );
    assert.ok(classified.mode);
    assert.notEqual(classified.bucket, "seller");
    assert.notEqual(classified.bucket, "vet402");
    assert.notEqual(classified.mode.key, "payment_refused");
    assert.notEqual(classified.mode.key, "payment_envelope_shape");
  });
}

test("中1: unusable declared resource + resource mismatch is unsorted, not vet402 or seller", () => {
  const shapeBase = {
    paymentIdentifierRequired: false,
    paymentResourceDeclared: true,
    paymentResourceDeclaredUnusable: true,
    paymentResourceEchoed: false,
    paymentIdentifierSent: false,
    paymentAmountAligned: true,
    paymentResourceUrlAligned: false,
  };
  const mismatchBody = RESOURCE_MISMATCH_EMPTY_URL_BODY;
  const unusable = classifyRow(
    unpaid402SellerRow({
      bodyHead: mismatchBody,
      paymentShape: shapeBase,
    }),
  );
  assert.ok(unusable.mode);
  assert.equal(unusable.bucket, "unsorted");
  assert.equal(unusable.mode.key, "other");
  assert.equal(paymentVet402EnvelopeMismatchOnRow({ bodyHead: mismatchBody, paymentShape: shapeBase }), true);

  const vet402NoEcho = classifyRow(
    proven(
      {
        bodyHead: '{"error":"verification_failed","message":"Resource mismatch: expected https://a.example/x, got https://b.example/y"}',
        paymentShape: {
          ...shapeBase,
          paymentResourceDeclared: true,
          paymentResourceDeclaredUnusable: false,
        },
      },
      { httpStatusPaid: 402 },
    ),
  );
  assert.ok(vet402NoEcho.mode);
  assert.equal(vet402NoEcho.mode.key, "payment_envelope_shape");
  assert.equal(vet402NoEcho.bucket, "vet402");

  const sellerEchoed = classifyRow(
    unpaid402SellerRow({
      bodyHead: '{"error":"verification_failed","message":"Resource mismatch: expected translate, got translate"}',
      paymentShape: {
        paymentResourceDeclared: true,
        paymentResourceDeclaredUnusable: false,
        paymentResourceEchoed: true,
        paymentIdentifierSent: false,
        paymentAmountAligned: true,
        paymentResourceUrlAligned: true,
      },
    }),
  );
  assert.ok(sellerEchoed.mode);
  assert.equal(sellerEchoed.bucket, "seller");
  assert.equal(sellerEchoed.mode.key, "payment_refused");
});

test("低1: payment identifier trim uses seller pattern prefix length", () => {
  const pattern3 = parseSafeSellerPaymentIdPattern("^pay[a-zA-Z0-9_-]{1,4}$");
  assert.ok(pattern3);
  assert.equal(pattern3.prefix.length, 3);
  const id3 = buildPaymentIdentifierId("f".repeat(32), pattern3);
  assert.equal(id3, "pay_fff");
  assert.equal(idMatchesSafeSellerPaymentIdPattern(id3, pattern3), true);

  const pattern5 = parseSafeSellerPaymentIdPattern("^pay_f[a-f]{1,8}$");
  assert.ok(pattern5);
  assert.equal(pattern5.prefix.length, 5);
  const id5 = buildPaymentIdentifierId("f".repeat(32), pattern5);
  assert.equal(id5.length, 5 + 8);
  assert.ok(idMatchesSafeSellerPaymentIdPattern(id5, pattern5));

  const birdeye = parseSafeSellerPaymentIdPattern("^pay_[a-f]{1,8}$");
  assert.ok(birdeye);
  const idPay = buildPaymentIdentifierId("f".repeat(32), birdeye);
  assert.equal(idPay, `pay_${"f".repeat(8)}`);
  assert.ok(idMatchesSafeSellerPaymentIdPattern(idPay, birdeye));
});

test("中3: root-relative 402 resource.url echoes seller text; shape flags use resolved absolute URLs", () => {
  const candidate = "https://base-only.example/apis/v2/foo";
  const declared = "/apis/v2/apollo/emailer_campaigns/search";
  const sellerResource = { url: declared, mimeType: "application/json", description: "Paid resource" };
  assert.equal(declaredPaymentResourceUrl(sellerResource, candidate), declared);
  assert.equal(
    resolvePaymentResourceUrl(declared, candidate),
    "https://base-only.example/apis/v2/apollo/emailer_campaigns/search",
  );
  const { headerValue } = encodeWithSellerResource(candidate, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: declared }));
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl: candidate,
  });
  assert.equal(observed.paymentResourceEchoed, true);
  assert.equal(observed.paymentResourceUrlAligned, true);
});

test("低4: userinfo on declared resource.url is undeclared and omitted from PAYMENT-SIGNATURE", () => {
  const credentialed = "https://user:pass@seller.example/task";
  const sellerResource = { url: credentialed, mimeType: "application/json" };
  assert.equal(declaredPaymentResourceUrl(sellerResource), null);
  assert.equal(
    evmV2PaymentSignatureResource({ resourceUrl: CANDIDATE_RESOURCE_URL, sellerResource }),
    undefined,
  );
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: CANDIDATE_RESOURCE_URL }));
});

test("正しい別 URL の宣言は従来どおり echo し、mismatch は seller", () => {
  const sellerResource = { url: "https://other.example/task", mimeType: "application/json" };
  assert.equal(declaredPaymentResourceUrl(sellerResource), "https://other.example/task");
  assert.deepEqual(evmV2PaymentSignatureResource({ resourceUrl: CANDIDATE_RESOURCE_URL, sellerResource }), {
    url: "https://other.example/task",
  });
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: "https://other.example/task" }));
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.equal(observed.paymentResourceEchoed, true);
  assert.equal(observed.paymentResourceUrlAligned, true);
  const classified = classifyRow(
    unpaid402SellerRow({
      bodyHead: `{"error":"verification_failed","message":"Resource mismatch: expected https://other.example/task, got https://other.example/task"}`,
      paymentShape: {
        paymentIdentifierRequired: false,
        paymentResourceDeclared: true,
        ...observed,
      },
    }),
  );
  assert.ok(classified.mode);
  assert.equal(classified.mode.key, "payment_refused");
  assert.equal(classified.bucket, "seller");
});

test("再現: 空 URL と Resource mismatch 本文は seller にならない", () => {
  const sellerResource = { url: "", mimeType: "application/json" };
  assert.equal(declaredPaymentResourceUrl(sellerResource), null);
  assert.equal(paymentResourceDeclaredUnusable(sellerResource, CANDIDATE_RESOURCE_URL), true);
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, sellerResource);
  assert.equal(JSON.stringify(decodePaymentResource(headerValue)), JSON.stringify({ url: CANDIDATE_RESOURCE_URL }));
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl: CANDIDATE_RESOURCE_URL,
  });
  const meta = {
    bodyHead: RESOURCE_MISMATCH_EMPTY_URL_BODY,
    paymentShape: {
      paymentIdentifierRequired: false,
      paymentResourceDeclared: true,
      paymentResourceDeclaredUnusable: true,
      ...observed,
    },
  };
  assert.equal(paymentResourceEchoedMismatchOnRow(meta), false);
  const classified = classifyRow(unpaid402SellerRow(meta));
  assert.ok(classified.mode);
  assert.notEqual(classified.bucket, "seller");
  assert.notEqual(classified.bucket, "vet402");
  assert.notEqual(classified.mode.key, "payment_refused");
  assert.notEqual(classified.mode.key, "payment_envelope_shape");
  assert.equal(classified.bucket, "unsorted");
});

test("l1-runner: EVM v1/v2 と Arc Gateway 署名後に paymentShapeMetaForEvmSignedHeader を書く", () => {
  const src = l1RunnerSource();
  const commitAt = fundsCommitIndex(src);
  const idx = src.indexOf("const builtAuthorization = buildAuthorization({", commitAt);
  assert.ok(idx > commitAt);
  const evmBlock = src.slice(idx, idx + 2800);
  assert.doesNotMatch(evmBlock, /if \(challenge\.x402Version === 2\) \{[\s\S]*paymentShapeFromSentHeader/);
  const gatewayIdx = src.indexOf("} else if (isArcGateway)");
  assert.ok(gatewayIdx > 0);
  const sharedShape = src.slice(gatewayIdx, gatewayIdx + 5200);
  assert.match(sharedShape, /paymentShapeMetaForEvmSignedHeader\(/);
  assert.match(sharedShape, /evmPaymentPath \|\| isArcGateway/);
});

const UNREADABLE_402_RESOURCE_FLAGS = {
  paymentIdentifierRequired: false,
  paymentIdentifierSent: false,
  paymentResourceDeclared: false,
  paymentResourceDeclaredUnusable: false,
  paymentResourceEchoed: false,
  paymentAmountAligned: true,
  paymentResourceUrlAligned: false,
};

const RESOURCE_MISMATCH_SAME_URL_BODY =
  '{"error":"verification_failed","message":"Resource mismatch: expected https://seller.example/task, got https://seller.example/task"}';

const IDENTIFIER_REQUIRED_BODY =
  '{"success":false,"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}';

const THIRD_BRANCH_TABLE: {
  name: string;
  bodyHead: string;
  paymentShape: Record<string, unknown>;
  key: string;
  bucket: "seller" | "vet402";
}[] = [
  {
    name: "(a) unreadable 402 resource + resource mismatch stays traditional payment_refused",
    bodyHead: RESOURCE_MISMATCH_SAME_URL_BODY,
    paymentShape: UNREADABLE_402_RESOURCE_FLAGS,
    key: "payment_refused",
    bucket: "seller",
  },
  {
    name: "(b) identifier not required and not sent stays traditional payment_refused",
    bodyHead: IDENTIFIER_REQUIRED_BODY,
    paymentShape: UNREADABLE_402_RESOURCE_FLAGS,
    key: "payment_refused",
    bucket: "seller",
  },
  {
    name: "402 required identifier and vet402 did not send stays payment_envelope_shape",
    bodyHead: IDENTIFIER_REQUIRED_BODY,
    paymentShape: { ...UNREADABLE_402_RESOURCE_FLAGS, paymentIdentifierRequired: true },
    key: "payment_envelope_shape",
    bucket: "vet402",
  },
];

for (const row of THIRD_BRANCH_TABLE) {
  test(`高1: ${row.name}`, () => {
    const classified = classifyRow(
      unpaid402SellerRow({
        bodyHead: row.bodyHead,
        paymentShape: row.paymentShape,
      }),
    );
    assert.ok(classified.mode);
    assert.equal(classified.mode.key, row.key);
    assert.equal(classified.bucket, row.bucket);
  });
}

test("高1: resource 欄が無い 402 は両旗が偽のまま mismatch は従来の payment_refused", () => {
  const headers = new Headers();
  const bodyText = JSON.stringify({ x402Version: 2, accepts: [BASE_ACCEPT] });
  assert.equal(gatewaySellerResource({ bodyText, headers }), null);
  const flags = paymentResourceShapeFlags({
    bodyText,
    headers,
    candidateResourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.deepEqual(flags, { paymentResourceDeclared: false, paymentResourceDeclaredUnusable: false });
  const sellerResource = null;
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, sellerResource);
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource,
    resourceUrl: CANDIDATE_RESOURCE_URL,
  });
  const classified = classifyRow(
    unpaid402SellerRow({
      bodyHead: RESOURCE_MISMATCH_SAME_URL_BODY,
      paymentShape: {
        paymentIdentifierRequired: false,
        ...flags,
        ...observed,
      },
    }),
  );
  assert.ok(classified.mode);
  assert.equal(classified.mode.key, "payment_refused");
  assert.equal(classified.bucket, "seller");
});

test("高1: 4KB 超 resource は欄あり・gateway は null ・宣言 URL が候補と違えば settled は PR 前のキー", () => {
  const pad = (n: number) => ({
    url: "https://other.example/declared",
    description: "d".repeat(n),
  });
  const base = Buffer.byteLength(JSON.stringify(pad(0)), "utf8");
  const overCap = pad(GATEWAY_RESOURCE_MAX_BYTES - base + 1);
  const bodyText = JSON.stringify({ x402Version: 2, resource: overCap, accepts: [BASE_ACCEPT] });
  const headers = new Headers();
  assert.equal(gatewaySellerResource({ bodyText, headers }), null);
  const flags = paymentResourceShapeFlags({
    bodyText,
    headers,
    candidateResourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.deepEqual(flags, { paymentResourceDeclared: true, paymentResourceDeclaredUnusable: false });
  const shapeResource = sellerResourceForPaymentShape({ bodyText, headers });
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, null);
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource: shapeResource,
    resourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.equal(observed.paymentResourceEchoed, false);
  const settled = classifyRow(
    proven(
      {
        bodyHead: PYDANTIC_INPUT_ERROR,
        paymentShape: {
          ...observed,
          ...flags,
          paymentIdentifierRequired: false,
          paymentAmountAligned: true,
        },
      },
      { status: "settled", txHash: TX, httpStatusPaid: 422 },
    ),
  );
  assert.ok(settled.mode);
  const traditional4k = classifyRow(
    proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 422 }),
  );
  assert.equal(settled.mode.key, traditional4k.mode?.key);
  assert.equal(settled.mode.key, "seller_fixable_input");
  assert.equal(settled.bucket, "seller");
});

function challengeWithResource(resource: unknown | undefined): { bodyText: string; headers: Headers } {
  const doc: Record<string, unknown> = { x402Version: 2, accepts: [BASE_ACCEPT] };
  if (resource !== undefined) doc.resource = resource;
  return { bodyText: JSON.stringify(doc), headers: new Headers() };
}

const RESOURCE_FIELD_FLAG_TABLE: {
  name: string;
  resource: unknown | undefined;
  declared: boolean;
  unusable: boolean;
}[] = [
  { name: "欠落", resource: undefined, declared: false, unusable: false },
  { name: "null", resource: null, declared: true, unusable: true },
  {
    name: "文字列 https",
    resource: "https://merchant.example/v1/search",
    declared: true,
    unusable: false,
  },
  { name: "文字列 http", resource: "http://merchant.example/v1/search", declared: true, unusable: true },
  { name: "数値", resource: 42, declared: true, unusable: true },
  { name: "配列", resource: ["/x"], declared: true, unusable: true },
  { name: "url 欠落 object", resource: { mimeType: "application/json" }, declared: true, unusable: true },
  { name: "url 数値", resource: { url: 7 }, declared: true, unusable: true },
  {
    name: "4KB 超",
    resource: (() => {
      const pad = (n: number) => ({ url: "https://seller.example/task", description: "d".repeat(n) });
      const base = Buffer.byteLength(JSON.stringify(pad(0)), "utf8");
      return pad(GATEWAY_RESOURCE_MAX_BYTES - base + 1);
    })(),
    declared: true,
    unusable: false,
  },
  {
    name: "正常 object",
    resource: { url: "https://other.example/task", mimeType: "application/json" },
    declared: true,
    unusable: false,
  },
];

test("高1 r20: resource が https 文字列だけの 402 は使える宣言として記録され settled_4xx は PR 前のキー", () => {
  const declared = "https://merchant.example/v1/search";
  const challenge = challengeWithResource(declared);
  assert.equal(gatewaySellerResource(challenge), null);
  const flags = paymentResourceShapeFlags({
    ...challenge,
    candidateResourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.deepEqual(flags, { paymentResourceDeclared: true, paymentResourceDeclaredUnusable: false });
  const shapeResource = sellerResourceForPaymentShape(challenge);
  assert.deepEqual(shapeResource, { url: declared });
  assert.equal(declaredPaymentResourceUrl(shapeResource, CANDIDATE_RESOURCE_URL), declared);
  const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, null);
  const observed = paymentShapeFromSentHeader({
    header: { headerName: "PAYMENT-SIGNATURE", headerValue },
    sellerResource: shapeResource,
    resourceUrl: CANDIDATE_RESOURCE_URL,
  });
  assert.equal(observed.paymentResourceEchoed, false);
  const row = proven(
    {
      bodyHead: PYDANTIC_INPUT_ERROR,
      paymentShape: { ...observed, ...flags, paymentIdentifierRequired: false, paymentAmountAligned: true },
    },
    { status: "settled", txHash: TX, httpStatusPaid: 422 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), true);
  const settled = classifyRow(row);
  const traditionalHttps = classifyRow(
    proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 422 }),
  );
  assert.equal(settled.mode?.key, traditionalHttps.mode?.key);
  assert.equal(settled.mode?.key, "seller_fixable_input");
  assert.equal(settled.bucket, "seller");
});

for (const row of RESOURCE_FIELD_FLAG_TABLE) {
  test(`resource 欄の形 → 記録旗: ${row.name}`, () => {
    const challenge = challengeWithResource(row.resource);
    assert.equal(paymentResourceDeclaredOnChallenge(challenge), row.declared);
    const flags = paymentResourceShapeFlags({
      ...challenge,
      candidateResourceUrl: CANDIDATE_RESOURCE_URL,
    });
    assert.deepEqual(flags, {
      paymentResourceDeclared: row.declared,
      paymentResourceDeclaredUnusable: row.unusable,
    });
  });
}

for (const row of RESOURCE_FIELD_FLAG_TABLE.filter((r) => r.declared && r.unusable)) {
  for (const httpStatusPaid of [402, 422] as const) {
    test(`欄あり・使えない → 未入金は seller にならず入金済みは PR 前のキー (${row.name}, paid ${httpStatusPaid})`, () => {
      const challenge = challengeWithResource(row.resource);
      const flags = paymentResourceShapeFlags({
        ...challenge,
        candidateResourceUrl: CANDIDATE_RESOURCE_URL,
      });
      const shapeResource = sellerResourceForPaymentShape(challenge);
      const { headerValue } = encodeWithSellerResource(CANDIDATE_RESOURCE_URL, gatewaySellerResource(challenge));
      const observed = paymentShapeFromSentHeader({
        header: { headerName: "PAYMENT-SIGNATURE", headerValue },
        sellerResource: shapeResource,
        resourceUrl: CANDIDATE_RESOURCE_URL,
      });
      const paymentShape = {
        ...observed,
        ...flags,
        paymentIdentifierRequired: false,
        paymentIdentifierSent: false,
        paymentAmountAligned: true,
      };
      const unpaid = classifyRow(
        unpaid402SellerRow({ bodyHead: RESOURCE_MISMATCH_EMPTY_URL_BODY, paymentShape }),
      );
      assert.notEqual(unpaid.bucket, "seller");
      if (httpStatusPaid === 422) {
        const settled = classifyRow(
          proven(
            { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape },
            { status: "settled", txHash: TX, httpStatusPaid: 422 },
          ),
        );
        const traditionalUnusable = classifyRow(
          proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 422 }),
        );
        assert.equal(settled.mode?.key, traditionalUnusable.mode?.key);
        assert.equal(settled.mode?.key, "seller_fixable_input");
        assert.equal(settled.bucket, "seller");
      }
    });
  }
}

const UNUSABLE_DECL_SHAPE = {
  paymentIdentifierRequired: false,
  paymentIdentifierSent: false,
  paymentResourceDeclared: true,
  paymentResourceDeclaredUnusable: true,
  paymentResourceEchoed: false,
  paymentAmountAligned: true,
  paymentResourceUrlAligned: false,
};

test("高1 r18 再現1: unusable declaration + invalid_payload resource mismatch text stays unsorted", () => {
  const bodyHead =
    '{"error":"invalid_payload","message":"Resource mismatch: expected https://seller.example/task, got https://seller.example/task"}';
  const classified = classifyRow(unpaid402SellerRow({ bodyHead, paymentShape: UNUSABLE_DECL_SHAPE }));
  assert.ok(classified.mode);
  assert.equal(classified.bucket, "unsorted");
  assert.notEqual(classified.bucket, "seller");
  assert.equal(classified.mode.key, "other");
});

test("高1 r18 再現2: unusable declaration + generic signature verification failed stays unsorted", () => {
  const bodyHead = '{"error":"verification_failed","message":"signature verification failed"}';
  const classified = classifyRow(unpaid402SellerRow({ bodyHead, paymentShape: UNUSABLE_DECL_SHAPE }));
  assert.ok(classified.mode);
  assert.equal(classified.bucket, "unsorted");
  assert.notEqual(classified.bucket, "seller");
  assert.equal(classified.mode.key, "other");
});

test("中1 r18: aligned URL + echo + identifier not required + payment_identifier_required body stays seller", () => {
  const classified = classifyRow(
    unpaid402SellerRow({
      bodyHead: IDENTIFIER_REQUIRED_BODY,
      paymentShape: {
        paymentIdentifierRequired: false,
        paymentIdentifierSent: false,
        paymentResourceDeclared: true,
        paymentResourceDeclaredUnusable: false,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentAmountAligned: true,
      },
    }),
  );
  assert.ok(classified.mode);
  assert.equal(classified.mode.key, "payment_refused");
  assert.equal(classified.bucket, "seller");
});

test("中1 r18: aligned URL + echo + identifier required not sent + payment_identifier_required body is unsorted", () => {
  const classified = classifyRow(
    unpaid402SellerRow({
      bodyHead: IDENTIFIER_REQUIRED_BODY,
      paymentShape: {
        paymentIdentifierRequired: true,
        paymentIdentifierSent: false,
        paymentResourceDeclared: true,
        paymentResourceDeclaredUnusable: false,
        paymentResourceEchoed: true,
        paymentResourceUrlAligned: true,
        paymentAmountAligned: true,
      },
    }),
  );
  assert.ok(classified.mode);
  assert.equal(classified.mode.key, "payment_envelope_shape");
  assert.equal(classified.bucket, "vet402");
});

const PRIVATE_DECLARATION_URLS: { name: string; url: string }[] = [
  { name: "http loopback", url: "http://127.0.0.1/path" },
  { name: "http link-local", url: "http://169.254.169.254/" },
  { name: "https loopback", url: "https://127.0.0.1/path" },
  { name: "https rfc1918 10", url: "https://10.0.0.1/x" },
  { name: "https rfc1918 172", url: "https://172.16.0.1/x" },
  { name: "https rfc1918 192", url: "https://192.168.1.1/x" },
  { name: "https ::1", url: "https://[::1]/x" },
  { name: "https ula", url: "https://[fc00::1]/x" },
  { name: "https public host only", url: "http://seller.example/task" },
];

for (const row of PRIVATE_DECLARATION_URLS) {
  test(`低1 r18: declaration URL host policy — ${row.name}`, () => {
    const sellerResource = { url: row.url, mimeType: "application/json" };
    const declared = declaredPaymentResourceUrl(sellerResource, CANDIDATE_RESOURCE_URL);
    if (row.name === "https public host only") {
      assert.equal(declared, null, "http absolute URLs are not declarations");
      return;
    }
    assert.equal(declared, null);
    assert.equal(paymentResourceDeclaredUnusable(sellerResource, CANDIDATE_RESOURCE_URL), true);
  });
}

const PYDANTIC_INPUT_ERROR = `{"detail":[{"type":"missing","loc":["body","query"],"msg":"Field required","input":{}}]}`;

const MISMATCH_FLAG_SHAPES: { name: string; paymentShape: Record<string, unknown> }[] = [
  {
    name: "declared unusable",
    paymentShape: {
      paymentResourceDeclaredUnusable: true,
      paymentResourceDeclared: true,
      paymentResourceEchoed: false,
      paymentAmountAligned: true,
      paymentIdentifierRequired: false,
      paymentIdentifierSent: false,
    },
  },
  {
    name: "declared not echoed",
    paymentShape: {
      paymentResourceDeclaredUnusable: false,
      paymentResourceDeclared: true,
      paymentResourceEchoed: false,
      paymentAmountAligned: true,
      paymentIdentifierRequired: false,
      paymentIdentifierSent: false,
    },
  },
  {
    name: "amount unaligned",
    paymentShape: {
      paymentResourceDeclaredUnusable: false,
      paymentResourceDeclared: true,
      paymentResourceEchoed: true,
      paymentAmountAligned: false,
      paymentIdentifierRequired: false,
      paymentIdentifierSent: false,
    },
  },
  {
    name: "identifier required not sent",
    paymentShape: {
      paymentResourceDeclaredUnusable: false,
      paymentResourceDeclared: true,
      paymentResourceEchoed: true,
      paymentAmountAligned: true,
      paymentIdentifierRequired: true,
      paymentIdentifierSent: false,
    },
  },
];

for (const flag of MISMATCH_FLAG_SHAPES) {
  for (const httpStatusPaid of [400, 422]) {
    test(`高1 r19: deposited settled ${httpStatusPaid} mismatch ${flag.name} stays PR-before seller_fixable_input`, () => {
      const row = proven(
        { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape: flag.paymentShape },
        { status: "settled", txHash: TX, httpStatusPaid },
      );
      assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), true);
      const traditional = classifyRow(
        proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid }),
      );
      const c = classifyRow(row);
      assert.ok(c.mode);
      assert.ok(traditional.mode);
      assert.equal(c.held, "settled_4xx");
      assert.equal(c.mode.key, traditional.mode.key);
      assert.equal(c.mode.key, "seller_fixable_input");
      assert.equal(c.bucket, "seller");
    });
  }
}

test("高1 r19: deposited settled 400 without paymentShape stays seller_fixable_input", () => {
  const row = proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 400 });
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
});

test("高1 r19: deposited settled 422 aligned flags stay seller_fixable_input", () => {
  const row = proven(
    { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape: ALIGNED_SHAPE },
    { status: "settled", txHash: TX, httpStatusPaid: 422 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
});

const PROPERTY_HTTP = [200, 400, 401, 402, 403, 404, 409, 410, 422, 429, 500, 503];
const PROPERTY_BODIES = [
  "",
  '{"error":"resource_mismatch","message":"x"}',
  '{"error":"verification_failed","message":"Resource mismatch: expected a, got b"}',
  '{"error":"verification_failed","message":"signature verification failed"}',
  '{"error":"invalid_signature","message":"signature verification failed"}',
  '{"error":"invalid_payload","message":"Resource mismatch: expected a, got b"}',
  '{"error":"payment_identifier_required","message":"Payment identifier is required for this endpoint"}',
  '{"error":"arbitrary","message":"noise"}',
  PYDANTIC_INPUT_ERROR,
];
const PROPERTY_DEPOSIT = [
  { status: "settle_failed" as const, txHash: null },
  { status: "settled" as const, txHash: TX },
];

function randomBool(seed: number): boolean {
  return ((seed * 1_103_515_245 + 12_345) >>> 0) & 1 ? true : false;
}

function paymentShapeFromSeed(seed: number): Record<string, unknown> {
  const pick = (bit: number) => randomBool(seed + bit);
  const paymentResourceDeclared = pick(2);
  const paymentResourceDeclaredUnusable = paymentResourceDeclared ? pick(1) : false;
  return {
    paymentResourceDeclaredUnusable,
    paymentResourceDeclared,
    paymentResourceEchoed: pick(3),
    paymentIdentifierRequired: pick(4),
    paymentIdentifierSent: pick(5),
    paymentAmountAligned: pick(6) ? true : false,
    paymentResourceUrlAligned: pick(7),
  };
}

/** origin/main modeKeyOf for the fixture rows in this file. Does not read paymentShape. */
function originMainModeKey(r: SellerRowFacts): string {
  const held = heldReasonOf({
    status: r.status,
    httpStatusPaid: r.httpStatusPaid,
    txHash: r.txHash === "" ? null : r.txHash,
    attemptedAt: r.attemptedAt,
    network: r.network,
  });
  if (held === "settled_4xx") {
    const code = r.httpStatusPaid;
    const s1 =
      r.network === "eip155:8453" &&
      (code === 400 || code === 422) &&
      paidAnswerNamesInputError(r.meta);
    if (s1) return "seller_fixable_input";
    return code === 400 || code === 404 || code === 415 || code === 422 ? "settled_then_rejected" : "settled_then_refused";
  }
  if (held === "unsettled_4xx") return "refused_no_charge";
  if (r.status === "settle_failed" && r.httpStatusPaid === 402) {
    const changed = r.meta?.requestBody === "declared" || r.meta?.requestQuery === "declared";
    return changed ? "refused_changed_request" : "payment_refused";
  }
  if (r.status === "settled" && r.httpStatusPaid !== null && r.httpStatusPaid >= 200 && r.httpStatusPaid <= 299) {
    return "accepted_not_delivered";
  }
  const code = r.httpStatusPaid;
  if (code === null) return "no_response_paid";
  if (code >= 200 && code <= 299) return "no_receipt";
  if (code === 402) return "payment_refused";
  if (code === 400 || code === 404 || code === 415 || code === 422) return r.status === "settled" ? "settled_then_rejected" : "other";
  if (code === 401 || code === 403) return "auth";
  if (code === 405) return "wrong_method";
  if (code === 408) return "no_response_paid";
  if (code === 429) return "rate_limited";
  if (code >= 500 && code <= 599) return "server_error_paid";
  return "other";
}

test("出口の関所プロパティ: 未入金 mismatch は seller にならず、入金済みは出口前 modeKey", () => {
  let cases = 0;
  for (let seed = 0; seed < 64; seed++) {
    const paymentShape = paymentShapeFromSeed(seed);
    const meta = { bodyHead: PROPERTY_BODIES[seed % PROPERTY_BODIES.length]!, paymentShape };
    const mismatch = paymentVet402EnvelopeMismatchOnRow(meta);
    for (const httpStatusPaid of PROPERTY_HTTP) {
      for (const deposit of PROPERTY_DEPOSIT) {
        const row = proven(meta, { httpStatusPaid, status: deposit.status, txHash: deposit.txHash });
        const held = heldReasonOf({
          status: row.status,
          httpStatusPaid: row.httpStatusPaid,
          txHash: row.txHash === "" ? null : row.txHash,
          attemptedAt: row.attemptedAt,
          network: row.network,
        });
        const c = classifyRow(row);
        cases++;
        const deposited = deposit.status === "settled" || Boolean(deposit.txHash);
        if (mismatch && !deposited) {
          assert.notEqual(
            c.bucket,
            "seller",
            `seed=${seed} http=${httpStatusPaid} status=${deposit.status} body=${meta.bodyHead}`,
          );
          assert.notEqual(
            fixMode(c.mode?.key ?? "other").side,
            "seller",
            `seed=${seed} http=${httpStatusPaid}`,
          );
        } else if (deposited) {
          const traditional = classifyRow(
            proven(
              { bodyHead: meta.bodyHead },
              { httpStatusPaid, status: deposit.status, txHash: deposit.txHash },
            ),
          );
          assert.equal(
            c.mode?.key,
            traditional.mode?.key,
            `seed=${seed} http=${httpStatusPaid} status=${deposit.status} body=${meta.bodyHead}`,
          );
          assert.equal(
            c.bucket,
            traditional.bucket,
            `seed=${seed} http=${httpStatusPaid} status=${deposit.status} body=${meta.bodyHead}`,
          );
        } else {
          assert.equal(
            c.mode?.key,
            modeKeyBeforeSellerEnvelopeOutlet(row, held),
            `seed=${seed} http=${httpStatusPaid} status=${deposit.status} body=${meta.bodyHead}`,
          );
        }
      }
    }
  }
  assert.ok(cases > 0);
});

test("差分: 食い違い偽の行は origin/main の modeKey と一致する", () => {
  let compared = 0;
  const bodies = [...PROPERTY_BODIES, '{"error":"missing_query"}', '{"error":"invalid_payload"}'];
  const https = [400, 402, 422, 404, 503];
  const shapes: Array<Record<string, unknown> | undefined> = [
    undefined,
    ALIGNED_SHAPE,
    { ...ALIGNED_SHAPE, paymentResourceUrlAligned: false },
    { ...ALIGNED_SHAPE, paymentIdentifierSent: false },
  ];
  for (const bodyHead of bodies) {
    for (const httpStatusPaid of https) {
      for (const paymentShape of shapes) {
        const meta = paymentShape ? { bodyHead, paymentShape } : { bodyHead };
        if (paymentVet402EnvelopeMismatchOnRow({ ...meta, requestBody: "declared", requestQuery: "empty" })) continue;
        for (const deposit of PROPERTY_DEPOSIT) {
          const row = proven(meta, { httpStatusPaid, status: deposit.status, txHash: deposit.txHash });
          const c = classifyRow(row);
          compared++;
          const held = heldReasonOf({
            status: row.status,
            httpStatusPaid: row.httpStatusPaid,
            txHash: row.txHash === "" ? null : row.txHash,
            attemptedAt: row.attemptedAt,
            network: row.network,
          });
          assert.equal(
            c.mode?.key,
            modeKeyBeforeSellerEnvelopeOutlet(row, held),
            `http=${httpStatusPaid} status=${deposit.status} body=${bodyHead} aligned=${String(paymentShape?.paymentResourceUrlAligned)}`,
          );
        }
        const unpaid402 = unpaid402SellerRow(meta);
        if (!paymentVet402EnvelopeMismatchOnRow(unpaid402.meta)) {
          const c402 = classifyRow(unpaid402);
          const held402 = heldReasonOf({
            status: unpaid402.status,
            httpStatusPaid: unpaid402.httpStatusPaid,
            txHash: unpaid402.txHash === "" ? null : unpaid402.txHash,
            attemptedAt: unpaid402.attemptedAt,
            network: unpaid402.network,
          });
          compared++;
          assert.equal(
            c402.mode?.key,
            modeKeyBeforeSellerEnvelopeOutlet(unpaid402, held402),
            `unpaid402 body=${bodyHead}`,
          );
        }
      }
    }
  }
  assert.ok(compared > 0);
});

test("fix-modes: modeKeyOf の出口関所は未入金の seller 側 mode を other に落とす", () => {
  const src = readFileSync("src/lib/sellers/fix-modes.ts", "utf8");
  const outlet = src.indexOf("function modeKeyOf(r: SellerRowFacts, held: HeldReason | null): string {");
  assert.ok(outlet > 0);
  const outletBlock = src.slice(outlet, outlet + 420);
  assert.match(outletBlock, /modeKeyBeforeSellerEnvelopeOutlet/);
  assert.match(outletBlock, /paymentEnvelopeJudgementOnRow/);
  assert.match(outletBlock, /fixMode\(key\)\.side === "seller"/);
  assert.match(outletBlock, /paymentDepositedOnRow/);
});

test("高2: 入金済み HTTP 503 食い違いは PR 前の server_error_paid", () => {
  const row = proven(
    { bodyHead: "", paymentShape: { ...UNUSABLE_DECL_SHAPE } },
    { status: "settled", txHash: TX, httpStatusPaid: 503 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), true);
  const traditional = classifyRow(
    proven({ bodyHead: "" }, { status: "settled", txHash: TX, httpStatusPaid: 503 }),
  );
  const c = classifyRow(row);
  assert.equal(c.mode?.key, traditional.mode?.key);
  assert.equal(c.mode?.key, "server_error_paid");
  assert.equal(c.bucket, "seller");
});

test("高2: 入金済み HTTP 200 食い違いは PR 前と同じ分類", () => {
  const row = proven(
    { bodyHead: '{"error":"resource_mismatch"}', paymentShape: { ...UNUSABLE_DECL_SHAPE } },
    { status: "settled", txHash: TX, httpStatusPaid: 200, payloadNonEmpty: false },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), true);
  const traditional = classifyRow(
    proven(
      { bodyHead: '{"error":"resource_mismatch"}' },
      { status: "settled", txHash: TX, httpStatusPaid: 200, payloadNonEmpty: false },
    ),
  );
  const c = classifyRow(row);
  assert.equal(c.mode?.key, traditional.mode?.key);
  assert.equal(c.mode?.key, "accepted_not_delivered");
  assert.equal(c.bucket, traditional.bucket);
  assert.notEqual(c.bucket, "seller");
});

const SIGNATURE_SHAPE_UNUSABLE_RESOURCES: { name: string; resource: unknown }[] = [
  { name: "http resource", resource: { url: "http://seller.example/item" } },
  { name: "null resource", resource: null },
  { name: "empty object", resource: {} },
  { name: "trailing space url", resource: { url: "https://seller.example/item " } },
];

function gatewayStylePaymentHeader(
  challenge: { bodyText: string; headers: Headers },
  resourceUrl: string,
) {
  const sellerResource = gatewaySellerResource(challenge);
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  });
  return encodePaymentHeader({
    x402Version: 2,
    accept: BASE_ACCEPT,
    payload: { signature: `0x${"aa".repeat(65)}`, authorization },
    resourceUrl,
    ...(sellerResource ? { resource: sellerResource } : {}),
  });
}

function evmV1PaymentHeader(resourceUrl: string) {
  const authorization = buildAuthorization({
    from: PAYER,
    to: BASE_ACCEPT.payTo,
    value: BASE_ACCEPT.amount,
    nowSec: 1_735_344_000,
    maxTimeoutSeconds: 300,
  });
  return encodePaymentHeader({
    x402Version: 1,
    accept: BASE_ACCEPT,
    payload: { signature: `0x${"bb".repeat(65)}`, authorization },
    resourceUrl,
  });
}

for (const row of SIGNATURE_SHAPE_UNUSABLE_RESOURCES) {
  test(`署名記録 Gateway: ${row.name} は欄あり・使えない`, () => {
    const challenge = challengeWithResource(row.resource);
    const header = gatewayStylePaymentHeader(challenge, CANDIDATE_RESOURCE_URL);
    const meta = paymentShapeMetaForEvmSignedHeader({
      challengeForPaymentHeader: challenge,
      header,
      candidateResourceUrl: CANDIDATE_RESOURCE_URL,
      paymentIdentifierRequired: false,
    });
    assert.equal(meta.paymentResourceDeclared, true);
    assert.equal(meta.paymentResourceDeclaredUnusable, true);
  });
}

for (const row of SIGNATURE_SHAPE_UNUSABLE_RESOURCES) {
  test(`署名記録 EVM x402 v1: ${row.name} は resource 旗を記録しない`, () => {
    const challenge = challengeWithResource(row.resource);
    const header = evmV1PaymentHeader(CANDIDATE_RESOURCE_URL);
    const meta = paymentShapeMetaForEvmSignedHeader({
      challengeForPaymentHeader: challenge,
      header,
      candidateResourceUrl: CANDIDATE_RESOURCE_URL,
      paymentIdentifierRequired: false,
    });
    assert.equal("paymentResourceDeclared" in meta, false);
    assert.equal("paymentResourceDeclaredUnusable" in meta, false);
    assert.equal("paymentResourceEchoed" in meta, false);
    assert.equal("paymentResourceUrlAligned" in meta, false);
    assert.equal(paymentEnvelopeJudgementOnRow({ paymentShape: meta }), "unknown");
  });
}

test("高1: EVM x402 v1 は 402 に resource があっても未入金・売り手拒否は従来キー", () => {
  const challenge = challengeWithResource({
    url: "https://other.example/task",
    mimeType: "application/json",
  });
  const header = evmV1PaymentHeader(CANDIDATE_RESOURCE_URL);
  const meta = paymentShapeMetaForEvmSignedHeader({
    challengeForPaymentHeader: challenge,
    header,
    candidateResourceUrl: CANDIDATE_RESOURCE_URL,
    paymentIdentifierRequired: false,
    challengeAcceptAmount: BASE_ACCEPT.amount,
  });
  assert.equal(paymentVet402EnvelopeMismatchOnRow({ paymentShape: meta }), false);
  const bodyHead = RESOURCE_MISMATCH_SAME_URL_BODY;
  const classified = classifyRow(
    unpaid402SellerRow({
      bodyHead,
      paymentShape: meta,
    }),
  );
  const traditional = classifyRow(unpaid402SellerRow({ bodyHead }));
  assert.ok(classified.mode);
  assert.ok(traditional.mode);
  assert.equal(classified.mode.key, traditional.mode.key);
  assert.equal(classified.bucket, traditional.bucket);
  assert.equal(classified.mode.key, "payment_refused");
  assert.equal(classified.bucket, "seller");
});

test("旗の無い行（paymentShape なし）は従来分類のまま（証拠なし）", () => {
  const row = proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 400 });
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  const c = classifyRow(row);
  assert.equal(c.mode?.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
});

const INVALID_SIGNATURE_BODY = '{"error":"invalid_signature","message":"signature verification failed"}';

test("高1 r23 再現1: resource declared only with invalid_signature stays seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: INVALID_SIGNATURE_BODY,
    paymentShape: { paymentResourceDeclared: true },
  });
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  assert.equal(paymentEnvelopeFactsIncomplete(row.meta), false);
  const traditional = classifyRow(unpaid402SellerRow({ bodyHead: INVALID_SIGNATURE_BODY }));
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.ok(traditional.mode);
  assert.equal(c.bucket, "seller");
  assert.equal(c.mode.key, traditional.mode.key);
  assert.notEqual(c.mode.key, "payment_envelope_shape");
});

test("高1 r23 再現2: paymentAmountAligned false alone stays payment_envelope_shape", () => {
  const row = unpaid402SellerRow({
    bodyHead: "",
    paymentShape: { paymentAmountAligned: false },
  });
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), true);
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("高1 r23 再現3: deposited seller_fixable_input with identifier required only stays seller", () => {
  const row = proven(
    { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape: { paymentIdentifierRequired: true } },
    { status: "settled", txHash: TX, httpStatusPaid: 400 },
  );
  assert.equal(paymentVet402EnvelopeMismatchOnRow(row.meta), false);
  assert.equal(paymentEnvelopeFactsIncomplete(row.meta), false);
  const traditional = classifyRow(
    proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 400 }),
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.ok(traditional.mode);
  assert.equal(c.mode.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
  assert.equal(c.mode.key, traditional.mode.key);
});

const FLAG_STATES: Array<boolean | null | undefined> = [true, false, null, undefined];

function isBooleanFlag(v: unknown): v is boolean {
  return v === true || v === false;
}

function expectedEnvelopeMismatch(shape: Record<string, unknown>): boolean {
  if (shape.paymentResourceDeclaredUnusable === true) return true;
  if (shape.paymentAmountAligned === false) return true;
  if (shape.paymentResourceDeclared === true && shape.paymentResourceEchoed === false) return true;
  if (shape.paymentIdentifierRequired === true && shape.paymentIdentifierSent === false) return true;
  return false;
}

test("高1 r23: 旗の全組で欠測は不一致にも facts incomplete にも使わない", () => {
  let cases = 0;
  for (const paymentAmountAligned of FLAG_STATES) {
    for (const paymentResourceDeclared of FLAG_STATES) {
      for (const paymentResourceEchoed of FLAG_STATES) {
        for (const paymentIdentifierRequired of FLAG_STATES) {
          for (const paymentIdentifierSent of FLAG_STATES) {
            const paymentShape: Record<string, unknown> = {};
            if (paymentAmountAligned !== undefined) paymentShape.paymentAmountAligned = paymentAmountAligned;
            if (paymentResourceDeclared !== undefined) paymentShape.paymentResourceDeclared = paymentResourceDeclared;
            if (paymentResourceEchoed !== undefined) paymentShape.paymentResourceEchoed = paymentResourceEchoed;
            if (paymentIdentifierRequired !== undefined) {
              paymentShape.paymentIdentifierRequired = paymentIdentifierRequired;
            }
            if (paymentIdentifierSent !== undefined) paymentShape.paymentIdentifierSent = paymentIdentifierSent;
            const meta = { bodyHead: INVALID_SIGNATURE_BODY, paymentShape };
            const mismatch = expectedEnvelopeMismatch(paymentShape);
            const judgement = paymentEnvelopeJudgementOnRow(meta);
            const anyMissing =
              !isBooleanFlag(paymentAmountAligned) ||
              !isBooleanFlag(paymentResourceDeclared) ||
              !isBooleanFlag(paymentResourceEchoed) ||
              !isBooleanFlag(paymentIdentifierRequired) ||
              !isBooleanFlag(paymentIdentifierSent);
            assert.equal(
              judgement,
              mismatch ? "mismatch" : anyMissing ? "unknown" : "aligned",
              JSON.stringify(paymentShape),
            );
            assert.equal(
              paymentVet402EnvelopeMismatchOnRow(meta),
              mismatch,
              JSON.stringify(paymentShape),
            );
            assert.equal(
              paymentEnvelopeFactsIncomplete(meta),
              (paymentIdentifierRequired === true && paymentIdentifierSent === false) ||
                (paymentResourceDeclared === true && paymentResourceEchoed === false),
              JSON.stringify(paymentShape),
            );
            const row = unpaid402SellerRow(meta);
            const c = classifyRow(row);
            assert.ok(c.mode);
            if (mismatch) {
              assert.notEqual(c.bucket, "seller", JSON.stringify(paymentShape));
            } else {
              const traditional = classifyRow(unpaid402SellerRow({ bodyHead: INVALID_SIGNATURE_BODY }));
              assert.equal(c.mode.key, traditional.mode?.key, JSON.stringify(paymentShape));
              assert.equal(c.bucket, traditional.bucket, JSON.stringify(paymentShape));
            }
            cases++;
          }
        }
      }
    }
  }
  assert.equal(cases, 4 ** 5);
});

const GATEWAY_IDENTIFIER_REQUIRED_SHAPE = {
  paymentIdentifierRequired: true,
  paymentIdentifierSent: false,
  paymentResourceDeclared: true,
  paymentResourceDeclaredUnusable: false,
  paymentResourceEchoed: true,
  paymentAmountAligned: true,
  paymentResourceUrlAligned: false,
};

test("高1 r24 再現: Arc Gateway identifier required deposited seller stays PR-before key", () => {
  const row = proven(
    { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape: GATEWAY_IDENTIFIER_REQUIRED_SHAPE },
    { status: "settled", txHash: TX, httpStatusPaid: 400 },
  );
  assert.equal(paymentEnvelopeJudgementOnRow(row.meta), "mismatch");
  const traditional = classifyRow(
    proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 400 }),
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.ok(traditional.mode);
  assert.equal(c.mode.key, traditional.mode.key);
  assert.equal(c.mode.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
});

test("高2 r24 再現: unusable resource deposited seller stays PR-before key", () => {
  const row = proven(
    { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape: { ...UNUSABLE_DECL_SHAPE } },
    { status: "settled", txHash: TX, httpStatusPaid: 400 },
  );
  assert.equal(paymentEnvelopeJudgementOnRow(row.meta), "mismatch");
  const traditional = classifyRow(
    proven({ bodyHead: PYDANTIC_INPUT_ERROR }, { status: "settled", txHash: TX, httpStatusPaid: 400 }),
  );
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.ok(traditional.mode);
  assert.equal(c.mode.key, traditional.mode.key);
  assert.equal(c.mode.key, "seller_fixable_input");
  assert.equal(c.bucket, "seller");
});

test("未入金 mismatch stays payment_envelope_shape", () => {
  const row = unpaid402SellerRow({
    bodyHead: INVALID_SIGNATURE_BODY,
    paymentShape: GATEWAY_IDENTIFIER_REQUIRED_SHAPE,
  });
  assert.equal(paymentEnvelopeJudgementOnRow(row.meta), "mismatch");
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.equal(c.mode.key, "payment_envelope_shape");
  assert.equal(c.bucket, "vet402");
});

test("未入金 unusable resource stays mismatch and not seller", () => {
  const row = unpaid402SellerRow({
    bodyHead: INVALID_SIGNATURE_BODY,
    paymentShape: { ...UNUSABLE_DECL_SHAPE },
  });
  assert.equal(paymentEnvelopeJudgementOnRow(row.meta), "mismatch");
  const c = classifyRow(row);
  assert.ok(c.mode);
  assert.notEqual(c.bucket, "seller");
  assert.equal(c.mode.key, "other");
});

test("入金済み×旗の全組は PR 前と同じキー", () => {
  let cases = 0;
  for (const paymentAmountAligned of FLAG_STATES) {
    for (const paymentResourceDeclared of FLAG_STATES) {
      for (const paymentResourceEchoed of FLAG_STATES) {
        for (const paymentIdentifierRequired of FLAG_STATES) {
          for (const paymentIdentifierSent of FLAG_STATES) {
            for (const paymentResourceDeclaredUnusable of [true, false, undefined] as const) {
              const paymentShape: Record<string, unknown> = {};
              if (paymentAmountAligned !== undefined) paymentShape.paymentAmountAligned = paymentAmountAligned;
              if (paymentResourceDeclared !== undefined) paymentShape.paymentResourceDeclared = paymentResourceDeclared;
              if (paymentResourceEchoed !== undefined) paymentShape.paymentResourceEchoed = paymentResourceEchoed;
              if (paymentIdentifierRequired !== undefined) {
                paymentShape.paymentIdentifierRequired = paymentIdentifierRequired;
              }
              if (paymentIdentifierSent !== undefined) paymentShape.paymentIdentifierSent = paymentIdentifierSent;
              if (paymentResourceDeclaredUnusable !== undefined) {
                paymentShape.paymentResourceDeclaredUnusable = paymentResourceDeclaredUnusable;
              }
              for (const httpStatusPaid of [200, 400, 422, 503] as const) {
                const payloadNonEmpty = httpStatusPaid === 200 ? false : undefined;
                const row = proven(
                  { bodyHead: PYDANTIC_INPUT_ERROR, paymentShape },
                  { status: "settled", txHash: TX, httpStatusPaid, payloadNonEmpty },
                );
                const traditional = classifyRow(
                  proven(
                    { bodyHead: PYDANTIC_INPUT_ERROR },
                    { status: "settled", txHash: TX, httpStatusPaid, payloadNonEmpty },
                  ),
                );
                const c = classifyRow(row);
                assert.equal(
                  c.mode?.key,
                  traditional.mode?.key,
                  JSON.stringify({ paymentShape, httpStatusPaid }),
                );
                cases++;
              }
            }
          }
        }
      }
    }
  }
  assert.equal(cases, 4 ** 5 * 3 * 4);
});

test("SFX25: Arc Gateway v2 PAYMENT-SIGNATURE header bytes stay signArcGateway output (no payment-identifier)", () => {
  const challenge = {
    bodyText: JSON.stringify({
      x402Version: 2,
      accepts: [BASE_ACCEPT],
      extensions: { "payment-identifier": { info: { required: true } } },
    }),
    headers: new Headers(),
  };
  const header = gatewayStylePaymentHeader(challenge, CANDIDATE_RESOURCE_URL);
  const decoded = JSON.parse(Buffer.from(header.headerValue, "base64").toString("utf8")) as {
    extensions?: unknown;
  };
  assert.equal(decoded.extensions, undefined);
  const meta = paymentShapeMetaForEvmSignedHeader({
    challengeForPaymentHeader: challenge,
    header,
    candidateResourceUrl: CANDIDATE_RESOURCE_URL,
    paymentIdentifierRequired: true,
    challengeAcceptAmount: BASE_ACCEPT.amount,
    omitPaymentIdentifierSent: true,
  });
  assert.equal("paymentIdentifierSent" in meta, false);
  assert.equal(paymentEnvelopeJudgementOnRow({ paymentShape: meta }), "unknown");
});

test("高1 r24: Gateway v1 X-PAYMENT cannot carry payment-identifier", () => {
  const header = evmV1PaymentHeader(CANDIDATE_RESOURCE_URL);
  const challenge = {
    bodyText: JSON.stringify({
      x402Version: 1,
      accepts: [BASE_ACCEPT],
      extensions: { "payment-identifier": { info: { required: true } } },
    }),
    headers: new Headers(),
  };
  const attached = paymentHeaderWithChallengeIdentifier(header, "ab".repeat(32), challenge);
  assert.equal(attached.headerValue, header.headerValue);
  const decoded = JSON.parse(Buffer.from(attached.headerValue, "base64").toString("utf8")) as {
    extensions?: unknown;
  };
  assert.equal(decoded.extensions, undefined);
});

test("l1-runner: Arc Gateway v2 does not mutate signed header for payment-identifier", () => {
  const src = l1RunnerSource();
  const gatewayIdx = src.indexOf("} else if (isArcGateway)");
  assert.ok(gatewayIdx > 0);
  const gatewayBlock = src.slice(gatewayIdx, gatewayIdx + 2800);
  assert.doesNotMatch(gatewayBlock, /paymentHeaderWithChallengeIdentifier\(/);
  assert.match(gatewayBlock, /header = gatewaySigned\.header/);
});

test("l1-runner: Arc Gateway paymentShape omits paymentIdentifierSent", () => {
  const src = l1RunnerSource();
  const gatewayIdx = src.indexOf("} else if (isArcGateway)");
  assert.ok(gatewayIdx > 0);
  const sharedShape = src.slice(gatewayIdx, gatewayIdx + 5200);
  assert.match(sharedShape, /omitPaymentIdentifierSent:\s*isArcGateway/);
});

function requiredIdentifierChallenge(idSchema: Record<string, unknown> | null): {
  bodyText: string;
  headers: Headers;
} {
  const paymentIdentifierExt: Record<string, unknown> = { info: { required: true } };
  if (idSchema) paymentIdentifierExt.schema = { properties: { id: idSchema } };
  const doc = {
    x402Version: 2,
    resource: { url: CANDIDATE_RESOURCE_URL },
    accepts: [BASE_ACCEPT],
    extensions: { "payment-identifier": paymentIdentifierExt },
  };
  return {
    bodyText: JSON.stringify(doc),
    headers: new Headers({
      "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64"),
    }),
  };
}

test("中1 r27: required identifier with minLength 129 and no pattern cannot build a nonce id", () => {
  const challenge = requiredIdentifierChallenge({ type: "string", minLength: 129 });
  assert.equal(paymentIdentifierRequiredOnChallenge(challenge), true);
  assert.equal(paymentIdentifierIdPatternOnChallenge(challenge), null);
  const material = "ab".repeat(32);
  assert.throws(() => assertPaymentIdentifierBuildable(material, challenge), /payment_identifier_id_shape/);
  assert.throws(() => paymentIdentifierFromChallenge(material, challenge), /payment_identifier_id_shape/);
});

test("中1 r27: required identifier with no pattern and no length bounds builds pay_ plus hex", () => {
  const challenge = requiredIdentifierChallenge(null);
  assert.equal(paymentIdentifierRequiredOnChallenge(challenge), true);
  assert.equal(paymentIdentifierIdPatternOnChallenge(challenge), null);
  const material = "ab".repeat(32);
  const id = assertPaymentIdentifierBuildable(material, challenge);
  assert.equal(id, `pay_${material}`);
  const ext = paymentIdentifierFromChallenge(material, challenge) as {
    "payment-identifier": { info: { id: string } };
  };
  assert.equal(ext["payment-identifier"].info.id, `pay_${material}`);
});

test("中1 r27: required identifier checks buildability before funds commit even when pattern is absent", () => {
  const src = l1RunnerSource();
  const commitAt = fundsCommitIndex(src);
  const identAt = src.lastIndexOf("if (evmPaymentPath && evmNeedsPaymentIdentifier)", commitAt);
  assert.ok(identAt > 0);
  const block = src.slice(identAt, commitAt);
  assert.match(block, /assertPaymentIdentifierBuildable\(/);
  assert.doesNotMatch(block, /pattern !== null/);
  assert.match(block, /releaseUnsignedReservation/);
  assert.match(block, /payment_identifier_unbuildable/);
  assert.match(block, /spent:\s*0n/);
});
