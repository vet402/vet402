// compare.ts の表の各行と本番で見た型（gzip・ゼロ hash・XRPL RLUSD）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { keccak256, toBytes } from "viem";
import { RLUSD_ISSUER } from "@/lib/observatory/xrpl402-payer";
import {
  compareFeedbackHash,
  comparePaymentAmount,
  comparePaymentToken,
  hashMatchesFeedbackHash,
  isZeroFeedbackHash,
  proofRlusdAmountMatchesRead,
} from "@/lib/erc8004-check/compare";
import { hashFeedbackBytes } from "@/lib/erc8004-check/feedback-uri";

const ZERO = `0x${"00".repeat(32)}`;
const NONZERO = `0x${"ab".repeat(32)}`;

test("feedback_hash — 非ゼロ hash が本文バイトと一致", () => {
  const body = '{"type":"ars-evidence/0.1"}';
  const bytes = new TextEncoder().encode(body);
  const hash = hashFeedbackBytes(bytes);
  const got = compareFeedbackHash({
    recordedHash: hash,
    feedbackUri: "data:application/json;base64,",
    contentBytes: bytes,
    gzipPayloadBytes: null,
    hasProofInBody: false,
    bodyUnreadable: false,
  });
  assert.equal(got.tri, "pass");
});

test("feedback_hash — 非ゼロ hash が一致しないと fail", () => {
  const bytes = new TextEncoder().encode("{}");
  const got = compareFeedbackHash({
    recordedHash: NONZERO,
    feedbackUri: "data:application/json;base64,",
    contentBytes: bytes,
    gzipPayloadBytes: null,
    hasProofInBody: false,
    bodyUnreadable: false,
  });
  assert.equal(got.tri, "fail");
});

test("feedback_hash — ゼロ hash・証明なしは unknown", () => {
  const bytes = new TextEncoder().encode("{}");
  const got = compareFeedbackHash({
    recordedHash: ZERO,
    feedbackUri: "data:application/json;base64,",
    contentBytes: bytes,
    gzipPayloadBytes: null,
    hasProofInBody: false,
    bodyUnreadable: false,
  });
  assert.equal(got.tri, "unknown");
  assert.equal(got.onChainData, true);
});

test("feedback_hash — ゼロ hash・data: に証明は unknown のまま onChainData", () => {
  const bytes = new TextEncoder().encode('{"proofOfPayment":{"txHash":"0x1"}}');
  const got = compareFeedbackHash({
    recordedHash: ZERO,
    feedbackUri: "data:application/json;base64,",
    contentBytes: bytes,
    gzipPayloadBytes: null,
    hasProofInBody: true,
    bodyUnreadable: false,
  });
  assert.equal(got.tri, "unknown");
  assert.equal(got.onChainData, true);
  assert.equal(got.unreadableReason, undefined);
});

test("feedback_hash — ゼロ hash・https に証明は feedback_hash_not_set", () => {
  const bytes = new TextEncoder().encode('{"proofOfPayment":{"txHash":"0x1"}}');
  const got = compareFeedbackHash({
    recordedHash: ZERO,
    feedbackUri: "https://example.com/f.json",
    contentBytes: bytes,
    gzipPayloadBytes: null,
    hasProofInBody: true,
    bodyUnreadable: false,
  });
  assert.equal(got.tri, "unknown");
  assert.equal(got.unreadableReason, "feedback_hash_not_set");
});

test("feedback_hash — 読めない時は feedback_uri_unreadable", () => {
  const got = compareFeedbackHash({
    recordedHash: NONZERO,
    feedbackUri: "https://example.com/f.json",
    contentBytes: null,
    gzipPayloadBytes: null,
    hasProofInBody: false,
    bodyUnreadable: true,
  });
  assert.equal(got.tri, "unknown");
  assert.equal(got.unreadableReason, "feedback_uri_unreadable");
});

test("feedback_hash — gzip の data: は圧縮前か開いた後の hash が一致すれば pass", () => {
  const json = '{"proofOfPayment":{"txHash":"0xcc"}}';
  const raw = new TextEncoder().encode(json);
  const gz = new Uint8Array(gzipSync(raw));
  assert.ok(hashMatchesFeedbackHash(keccak256(raw), raw, gz));
  const fromGz = compareFeedbackHash({
    recordedHash: hashFeedbackBytes(raw),
    feedbackUri: "data:application/json;enc=gzip;base64,",
    contentBytes: raw,
    gzipPayloadBytes: gz,
    hasProofInBody: true,
    bodyUnreadable: false,
  });
  assert.equal(fromGz.tri, "pass");
});

test("isZeroFeedbackHash", () => {
  assert.ok(isZeroFeedbackHash(ZERO));
  assert.ok(!isZeroFeedbackHash(NONZERO));
});

test("token — 証明 RLUSD と読み RLUSD:issuer が pass（agent 57008 型）", () => {
  assert.equal(
    comparePaymentToken({
      network: "xrpl:0",
      paymentKind: "xrpl",
      proofAsset: "RLUSD",
      readAsset: `RLUSD:${RLUSD_ISSUER}`,
    }),
    "pass",
  );
});

test("amount — RLUSD 0.01 と最小単位 10000", () => {
  assert.ok(proofRlusdAmountMatchesRead("0.01", "10000"));
  assert.equal(
    comparePaymentAmount({
      network: "xrpl:0",
      paymentKind: "xrpl",
      tokenTri: "pass",
      proofAmount: "0.01",
      readAmount: "10000",
      readAsset: `RLUSD:${RLUSD_ISSUER}`,
      proofAsset: "RLUSD",
    }),
    "pass",
  );
});

test("token — 証明なし・Base USDC 読みは pass", () => {
  assert.equal(
    comparePaymentToken({
      network: "eip155:8453",
      paymentKind: "evm",
      proofAsset: "",
      readAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    }),
    "pass",
  );
});

test("token — 証明なし・未知の読みは unknown", () => {
  assert.equal(
    comparePaymentToken({
      network: "eip155:8453",
      paymentKind: "evm",
      proofAsset: "",
      readAsset: "0x0000000000000000000000000000000000000001",
    }),
    "unknown",
  );
});

test("amount — token が pass でない時は unknown", () => {
  assert.equal(
    comparePaymentAmount({
      network: "eip155:8453",
      paymentKind: "evm",
      tokenTri: "unknown",
      proofAmount: "1",
      readAmount: "1",
      readAsset: null,
      proofAsset: "USDC",
    }),
    "unknown",
  );
});

test("amount — 整数一致で pass", () => {
  assert.equal(
    comparePaymentAmount({
      network: "eip155:8453",
      paymentKind: "evm",
      tokenTri: "pass",
      proofAmount: "10000",
      readAmount: "10000",
      readAsset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      proofAsset: "USDC",
    }),
    "pass",
  );
});