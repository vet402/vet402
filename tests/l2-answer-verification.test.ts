// Run: npx tsx --test tests/l2-answer-verification.test.ts
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleSellerFacts,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer } from "@/lib/decision/rules";
import {
  attachL2AnswerToDecision,
  L2_ANSWER_MISMATCH,
  L2_ANSWER_VERIFIED,
  l2AnswerCheckOf,
} from "@/lib/decision/l2-answer-attach";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import { L2_ANSWER_AFFECTS_RECOMMENDATION } from "@/lib/observatory/l2-answer";
import { verifyL2AnswerFromStoredPurchase } from "@/lib/observatory/l2-answer";
import type { StoredAnswer } from "@/lib/observatory/answer-check";
import { challengeDocumentOf, type L2AnswerPurchaseRow } from "@/lib/decision/l2-answer-row";

const challengeEcho = {
  extensions: {
    vet402: { answer: { kind: "echo", fields: ["miles"] } },
    bazaar: { info: { input: { body: { miles: 2 } } } },
  },
  accepts: [{ outputSchema: { output: { type: "object" } } }],
};

const challengeScale = {
  extensions: {
    vet402: { answer: { kind: "scale", in: "miles", out: "km", factor: 1.609344 } },
    bazaar: { info: { input: { body: { miles: 2 } } } },
  },
  accepts: [{}],
};

const challengeNoRecipe = { accepts: [{}] };

function stored(over: Partial<StoredAnswer>): StoredAnswer {
  return {
    purchaseId: "p1",
    endpointKey: "ep1",
    attemptedAt: "2026-11-28T00:00:00.000Z",
    status: "settled",
    httpStatus: 200,
    contentType: "application/json",
    bodyHead: '{"miles":2,"km":3.218688}',
    bodyBytes: 25,
    resourceUrl: "https://example.com/api",
    challengeDocument: challengeScale,
    requestQuery: null,
    requestQuerySha256: null,
    requestBody: "declared",
    requestBodySha256: createHash("sha256").update('{"miles":2}', "utf8").digest("hex"),
    catalogDeclaredSchema: null,
    l2Reading: "match",
    bodyIncomplete: null,
    ...over,
  };
}

function purchaseRow(over: Partial<L2AnswerPurchaseRow>): L2AnswerPurchaseRow {
  return {
    purchaseId: "p1",
    endpointKey: "ep1",
    attemptedAt: "2026-11-28T00:00:00.000Z",
    status: "settled",
    httpStatusPaid: 200,
    l2Schema: "match",
    catalogDeclaredSchema: null,
    resourceUrl: "https://example.com/api",
    challengeDocument: challengeScale,
    rawResponseMeta: {},
    ...over,
  };
}

const PROBES = [
  { probedAt: "2026-11-28T10:00:00Z", verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" },
];

test("scale: correct answer yields verified", () => {
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeScale }));
  assert.equal(r.scope, "in_scope");
  assert.equal(r.outcome, "verified");
  assert.equal(r.kind, "scale");
});

test("scale: wrong answer yields mismatch", () => {
  const r = verifyL2AnswerFromStoredPurchase(
    stored({ challengeDocument: challengeScale, bodyHead: '{"miles":2,"km":9}', bodyBytes: 18 }),
  );
  assert.equal(r.outcome, "mismatch");
});

test("no recipe: out of scope", () => {
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeNoRecipe }));
  assert.equal(r.scope, "out_of_scope");
});

test("attach adds l2_answer_verified without changing recommendation when flag off", () => {
  assert.equal(L2_ANSWER_AFFECTS_RECOMMENDATION, false);
  const purchases: PurchaseInput[] = [
    {
      attemptedAt: "2026-11-28T09:00:00Z",
      status: "settled",
      latencyMs: 100,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      l2Schema: "match",
      txHash: "0xabc",
      network: "eip155:8453",
      l2Detail: { missing: [], declarationHash: "d", responseHash: "h", reason: null },
    },
  ];
  const input: SellerFactsInput = {
    probes: PROBES,
    purchases,
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: { properties: { output: {} } },
    method: "POST",
    declaredInput: null,
    lastAttemptAt: purchases[0]!.attemptedAt,
  };
  const facts = assembleSellerFacts(input);
  const before = decidePayer(facts);
  const subject: DecisionSubject = {
    type: "resource",
    id: null,
    endpoint_id: "e1",
    observatory_id: "obs1",
    canonical_url: "https://example.com/api",
    method: "POST",
  };
  const base = buildDecision({
    role: "payer",
    subject,
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
    spendingHalted: false,
  });
  const meta = {
    bodyHead: '{"miles":2,"km":3.218688}',
    bodyBytes: 25,
    contentType: "application/json",
    requestBody: "declared",
    requestBodySha256: createHash("sha256").update('{"miles":2}', "utf8").digest("hex"),
    l2: { responseHash: "h" },
  };
  const row = purchaseRow({
    challengeDocument: challengeScale,
    rawResponseMeta: meta,
  });
  assert.equal(l2AnswerCheckOf(row).outcome, "verified");
  const after = attachL2AnswerToDecision(base, row);
  assert.equal(after.recommendation, before.recommendation);
  assert.equal(after.recommendation, base.recommendation);
  assert.ok(after.reason_codes.includes(L2_ANSWER_VERIFIED));
  assert.ok(!after.reason_codes.includes(L2_ANSWER_MISMATCH));
  assert.equal(after.l2_answer?.outcome, "verified");
  // Flag off: existing codes, reasons and every other field stay exactly as built.
  assert.deepEqual(after.reason_codes.slice(0, base.reason_codes.length), base.reason_codes);
  assert.equal(after.reason_codes.length, base.reason_codes.length + 1);
  assert.deepEqual(after.reasons.slice(0, base.reasons.length), base.reasons);
  const { reason_codes: _a, reasons: _b, l2_answer: _c, ...restAfter } = after;
  const { reason_codes: _d, reasons: _e, ...restBase } = base;
  assert.deepEqual(restAfter, restBase);
  assert.equal(after.reasons.at(-1)?.code, L2_ANSWER_VERIFIED);
  assert.equal(after.reasons.at(-1)?.effect, "none");
});

test("attach adds l2_answer_mismatch without changing recommendation when flag off", () => {
  const purchases: PurchaseInput[] = [
    {
      attemptedAt: "2026-11-28T09:00:00Z",
      status: "settled",
      latencyMs: 100,
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      l2Schema: "match",
      txHash: "0xabc",
      network: "eip155:8453",
      l2Detail: { missing: [], declarationHash: "d", responseHash: "h", reason: null },
    },
  ];
  const facts = assembleSellerFacts({
    probes: PROBES,
    purchases,
    settlements30d: { raw: 1, real: 1, test: 0, uniquePayersReal: 1 },
    payees: [],
    declaredSchema: null,
    method: "POST",
    declaredInput: null,
    lastAttemptAt: purchases[0]!.attemptedAt,
  });
  const before = decidePayer(facts);
  const base: DecisionResult = buildDecision({
    role: "payer",
    subject: {
      type: "resource",
      id: null,
      endpoint_id: "e1",
      observatory_id: "obs1",
      canonical_url: "https://example.com/api",
      method: "POST",
    },
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
  });
  const row = purchaseRow({
    challengeDocument: challengeEcho,
    rawResponseMeta: {
      bodyHead: '{"miles":1}',
      bodyBytes: 11,
      requestBody: "declared",
      requestBodySha256: createHash("sha256").update('{"miles":2}', "utf8").digest("hex"),
      l2: { responseHash: "h2" },
    },
  });
  const after = attachL2AnswerToDecision(base, row);
  assert.equal(after.recommendation, before.recommendation);
  assert.ok(after.reason_codes.includes(L2_ANSWER_MISMATCH));
  assert.deepEqual(after.reason_codes.slice(0, base.reason_codes.length), base.reason_codes);
  assert.deepEqual(after.reasons.slice(0, base.reasons.length), base.reasons);
  assert.equal(after.reasons.at(-1)?.effect, "none");
});

test("attach keeps reasons added earlier (seller_refunded_failures evidence link) untouched", () => {
  const facts = assembleSellerFacts({
    probes: PROBES,
    purchases: [],
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: null,
    method: "POST",
    declaredInput: null,
    lastAttemptAt: null,
  });
  const built = buildDecision({
    role: "payer",
    subject: { type: "resource", id: null, endpoint_id: "e1", observatory_id: "obs1", canonical_url: "https://example.com/api", method: "POST" },
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
  });
  const refundReason = {
    code: "seller_refunded_failures",
    text: "t",
    effect: "none" as const,
    max_recommendation: null,
    evidence_status: "linked" as const,
    evidence: [{ kind: "record" as const, id: null, url: "https://vet402.com/sellers/example.com" }],
  };
  const base = {
    ...built,
    reason_codes: [...built.reason_codes, "seller_refunded_failures"],
    reasons: [...built.reasons, refundReason as unknown as (typeof built.reasons)[number]],
  };
  const row = purchaseRow({
    challengeDocument: challengeScale,
    rawResponseMeta: {
      bodyHead: '{"miles":2,"km":3.218688}',
      bodyBytes: 25,
      requestBody: "declared",
      requestBodySha256: createHash("sha256").update('{"miles":2}', "utf8").digest("hex"),
    },
  });
  const after = attachL2AnswerToDecision(base, row);
  assert.deepEqual(after.reasons.slice(0, base.reasons.length), base.reasons);
  assert.equal(after.recommendation, base.recommendation);
});

test("out of scope: decision object is returned unchanged", () => {
  const facts = assembleSellerFacts({
    probes: PROBES,
    purchases: [],
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: null,
    method: "POST",
    declaredInput: null,
    lastAttemptAt: null,
  });
  const base = buildDecision({
    role: "payer",
    subject: { type: "resource", id: null, endpoint_id: "e1", observatory_id: "obs1", canonical_url: "https://example.com/api", method: "POST" },
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
  });
  assert.equal(attachL2AnswerToDecision(base, purchaseRow({ challengeDocument: challengeNoRecipe })), base);
  assert.equal(attachL2AnswerToDecision(base, purchaseRow({ challengeDocument: null, rawResponseMeta: null })), base);
  assert.equal(attachL2AnswerToDecision(base, null), base);
});

function scaleBody(km: string): Partial<StoredAnswer> {
  const bodyHead = `{"miles":2,"km":${km}}`;
  return { challengeDocument: challengeScale, bodyHead, bodyBytes: Buffer.byteLength(bodyHead, "utf8") };
}

test("rounding: a seller that rounds the exact answer is verified, not mismatch", () => {
  for (const km of ["3.22", "3.2", "3", "3.218688", "3.2186880000000001", '"3.22"']) {
    const r = verifyL2AnswerFromStoredPurchase(stored(scaleBody(km)));
    assert.equal(r.outcome, "verified", `km=${km}`);
  }
  for (const km of ["3.21", "3.3", "4", "32.18688"]) {
    const r = verifyL2AnswerFromStoredPurchase(stored(scaleBody(km)));
    assert.equal(r.outcome, "mismatch", `km=${km}`);
  }
});

test("float noise: 0.1 * 3 matches 0.3 under mul", () => {
  const challengeMul = {
    extensions: {
      vet402: { answer: { kind: "mul", left: "a", right: "b", out: "p" } },
      bazaar: { info: { input: { body: { a: 0.1, b: 3 } } } },
    },
    accepts: [{}],
  };
  const bodyHead = '{"p":0.3}';
  const r = verifyL2AnswerFromStoredPurchase(
    stored({
      challengeDocument: challengeMul,
      bodyHead,
      bodyBytes: bodyHead.length,
      requestBodySha256: createHash("sha256").update('{"a":0.1,"b":3}', "utf8").digest("hex"),
    }),
  );
  assert.equal(r.outcome, "verified");
});

test("key order and extra fields (such as a timestamp) do not cause mismatch", () => {
  const bodyHead = '{"generated_at":"2026-11-29T01:02:03Z","km":3.218688,"miles":2}';
  const r = verifyL2AnswerFromStoredPurchase(
    stored({ challengeDocument: challengeScale, bodyHead, bodyBytes: bodyHead.length }),
  );
  assert.equal(r.outcome, "verified");
});

test("echo without named fields: a differing value is not_checked, never mismatch", () => {
  const challengeEchoAll = {
    extensions: { vet402: { answer: { kind: "echo" } }, bazaar: { info: { input: { body: { miles: 2 } } } } },
    accepts: [{}],
  };
  const bodyHead = '{"miles":1}';
  const r = verifyL2AnswerFromStoredPurchase(
    stored({ challengeDocument: challengeEchoAll, bodyHead, bodyBytes: bodyHead.length }),
  );
  assert.equal(r.outcome, "not_checked");
});

test("sent inputs that cannot be proven are not_checked", () => {
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeScale, requestBodySha256: "00" }));
  assert.equal(r.outcome, "not_checked");
});

test("incomplete stored body is not_checked", () => {
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeScale, bodyIncomplete: true }));
  assert.equal(r.outcome, "not_checked");
});

test("challenge_402 envelope: the recipe is read from document, as stored by purchase-evidence", () => {
  const envelope = { v: 1, source: "body", protocol: "x402", httpStatus: 402, x402Version: 2, acceptsCount: 1, selectedAccept: 0, document: challengeScale };
  assert.equal(challengeDocumentOf(envelope), challengeScale);
  assert.equal(challengeDocumentOf(challengeScale), challengeScale);
  assert.deepEqual(challengeDocumentOf(null), {});
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeDocumentOf(envelope) }));
  assert.equal(r.outcome, "verified");
  // Without unwrapping, the envelope hides extensions and every row would be out of scope.
  assert.equal(verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: envelope })).scope, "out_of_scope");
});

const challengeMulAB = (a: number, b: number) => ({
  extensions: {
    vet402: { answer: { kind: "mul", left: "a", right: "b", out: "p" } },
    bazaar: { info: { input: { body: { a, b } } } },
  },
  accepts: [{}],
});

function mulStored(a: number, b: number, bodyHead: string, over: Partial<StoredAnswer> = {}): StoredAnswer {
  return stored({
    challengeDocument: challengeMulAB(a, b),
    bodyHead,
    bodyBytes: Buffer.byteLength(bodyHead, "utf8"),
    requestBodySha256: createHash("sha256").update(JSON.stringify({ a, b }), "utf8").digest("hex"),
    ...over,
  });
}

test("rounding at a half: any common rounding rule is verified", () => {
  // 2.5: Python round gives 2, half up gives 3. 1.005: toFixed gives 1.00, decimal half up gives 1.01.
  for (const p of ["2", "3"]) assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(0.5, 5, `{"p":${p}}`)).outcome, "verified", p);
  for (const p of ["1.00", "1.01", "1"]) assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(1.005, 1, `{"p":${p}}`)).outcome, "verified", p);
  for (const p of ["-2", "-3"]) assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(-0.5, 5, `{"p":${p}}`)).outcome, "verified", p);
  for (const p of ["1", "4"]) assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(0.5, 5, `{"p":${p}}`)).outcome, "mismatch", p);
});

test("bare JSON value: compared when the recipe has one answer", () => {
  assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "6")).outcome, "verified");
  assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "7")).outcome, "mismatch");
  assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "[6]")).outcome, "not_checked");
});

test("body that is not JSON is not_checked, never mismatch", () => {
  assert.equal(verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "six")).outcome, "not_checked");
});

test("unproven inputs win over a bad body: not_checked, not mismatch", () => {
  const r = verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "not json", { requestBodySha256: "00" }));
  assert.equal(r.outcome, "not_checked");
  const r2 = verifyL2AnswerFromStoredPurchase(mulStored(2, 3, "7", { requestBodySha256: "00" }));
  assert.equal(r2.outcome, "not_checked");
});

test("echo without named fields and a body that is not JSON: never mismatch", () => {
  const challengeEchoAll = {
    extensions: { vet402: { answer: { kind: "echo" } }, bazaar: { info: { input: { body: { miles: 2 } } } } },
    accepts: [{}],
  };
  const r = verifyL2AnswerFromStoredPurchase(stored({ challengeDocument: challengeEchoAll, bodyHead: "oops", bodyBytes: 4 }));
  assert.notEqual(r.outcome, "mismatch");
});
