// Required payment-identifier on Solana, XRPL, Stellar, and Hedera PAYMENT-SIGNATURE headers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeSolanaPaymentHeader, SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { paymentPayloadEvidence } from "@/lib/observatory/purchase-evidence";
import {
  assertPaymentIdentifierBuildable,
  assertPaymentIdentifierPreSignReachable,
  attachPaymentIdentifierWhenRequired,
  l1PaymentIdentifierMaterialProbes,
  paymentIdentifierRequiredOnChallenge,
  resolvePaymentIdentifierUniqueMaterial,
} from "@/lib/observatory/payment-signature-shape";
import { encodePaymentHeader, type ChallengeAccept } from "@/lib/observatory/x402-payer";

const RESOURCE_URL = "https://seller.example/task";

function challengeDoc(
  accept: ChallengeAccept,
  idSchema: Record<string, unknown> | null | "none",
  x402Version = 2,
): { bodyText: string; headers: Headers } {
  const paymentIdentifierExt: Record<string, unknown> = { info: { required: true } };
  if (idSchema && idSchema !== "none") paymentIdentifierExt.schema = { properties: { id: idSchema } };
  const doc = {
    x402Version,
    resource: { url: RESOURCE_URL },
    accepts: [accept],
    extensions: idSchema === "none" ? {} : { "payment-identifier": paymentIdentifierExt },
  };
  const bodyText = JSON.stringify(doc);
  return {
    bodyText,
    headers: new Headers({ "PAYMENT-REQUIRED": Buffer.from(bodyText).toString("base64") }),
  };
}

const SOL_ACCEPT: ChallengeAccept = {
  scheme: "exact",
  network: SOLANA_MAINNET_CAIP2,
  amount: "3000",
  asset: SOLANA_USDC_MINT,
  payTo: "7EqQDG52Q1MX5cQ2K5Y8VwE8aWpzJZyJz5rJz9qJz9q",
  maxTimeoutSeconds: 300,
  extra: { feePayer: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" },
};

const XRPL_ACCEPT: ChallengeAccept = {
  scheme: "exact",
  network: "xrpl:0",
  amount: "10000",
  asset: "524C555344000000000000000000000000000000",
  payTo: "rPAYEE123456789012345678901234",
  maxTimeoutSeconds: 300,
};

const STELLAR_ACCEPT: ChallengeAccept = {
  scheme: "exact",
  network: "stellar:pubnet",
  amount: "3000",
  asset: "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  payTo: "GBDUMMY",
  maxTimeoutSeconds: 300,
};

const HEDERA_ACCEPT: ChallengeAccept = {
  scheme: "exact",
  network: "hedera:mainnet",
  amount: "100000000",
  asset: "HBAR",
  payTo: "0.0.1234",
  maxTimeoutSeconds: 300,
  extra: { feePayer: "0.0.9" },
};

function headerId(headerValue: string): string | undefined {
  const body = JSON.parse(Buffer.from(headerValue, "base64").toString("utf8")) as {
    extensions?: { "payment-identifier"?: { info?: { id?: string } } };
  };
  return body.extensions?.["payment-identifier"]?.info?.id;
}

function solanaBaseHeader() {
  return encodeSolanaPaymentHeader({
    accept: SOL_ACCEPT,
    transactionB64: "QUFB",
    resourceUrl: RESOURCE_URL,
  });
}

function xrplBaseHeader() {
  return encodePaymentHeader({
    x402Version: 2,
    accept: XRPL_ACCEPT,
    payload: { signedTxBlob: "deadbeef", invoiceId: "inv-1" },
    resourceUrl: RESOURCE_URL,
  });
}

function stellarBaseHeader() {
  return encodePaymentHeader({
    x402Version: 2,
    accept: STELLAR_ACCEPT,
    payload: { transaction: "AAAA" },
    resourceUrl: RESOURCE_URL,
  });
}

function hederaBaseHeader() {
  return encodePaymentHeader({
    x402Version: 2,
    accept: HEDERA_ACCEPT,
    payload: { transaction: "BBBB" },
    resourceUrl: RESOURCE_URL,
  });
}

test("Solana: required 402 attaches payment-identifier from memo material", () => {
  const challenge = challengeDoc(SOL_ACCEPT, null);
  assert.equal(paymentIdentifierRequiredOnChallenge(challenge), true);
  const memo = "c".repeat(32);
  const base = solanaBaseHeader();
  const withId = attachPaymentIdentifierWhenRequired(base, {
    required: true,
    uniqueMaterial: memo,
    challenge,
    solanaMemoSha256Fallback: true,
  });
  assert.notEqual(withId.headerValue, base.headerValue);
  const id = headerId(withId.headerValue);
  assert.equal(id, `pay_${memo}`);
});

test("Solana: no required flag keeps header bytes identical", () => {
  const noReq = challengeDoc(SOL_ACCEPT, "none");
  assert.equal(paymentIdentifierRequiredOnChallenge(noReq), false);
  const base = solanaBaseHeader();
  const unchanged = attachPaymentIdentifierWhenRequired(base, {
    required: false,
    uniqueMaterial: "d".repeat(32),
    challenge: noReq,
    solanaMemoSha256Fallback: true,
  });
  assert.equal(unchanged.headerValue, base.headerValue);
});

test("Solana: minLength 129 pre-sign probes fail before any material is fixed", () => {
  const challenge = challengeDoc(SOL_ACCEPT, { type: "string", minLength: 129 });
  assert.throws(
    () => assertPaymentIdentifierPreSignReachable(challenge, l1PaymentIdentifierMaterialProbes("solana")),
    /payment_identifier_id_shape/,
  );
});

test("Solana: memo too short for minLength uses sha256(memo) as identifier material", () => {
  const challenge = challengeDoc(SOL_ACCEPT, { type: "string", minLength: 40, maxLength: 128 });
  const memo = "e".repeat(32);
  const material = resolvePaymentIdentifierUniqueMaterial(memo, challenge, { solanaMemoSha256Fallback: true });
  const expectedHash = createHash("sha256").update(memo).digest("hex");
  assert.equal(material, expectedHash);
  const id = assertPaymentIdentifierBuildable(material, challenge);
  assert.ok(id.length >= 40);
});

test("XRPL: required 402 attaches identifier from signed tx hash material", () => {
  const challenge = challengeDoc(XRPL_ACCEPT, null);
  const hash = "a".repeat(64);
  const withId = attachPaymentIdentifierWhenRequired(xrplBaseHeader(), {
    required: true,
    uniqueMaterial: hash,
    challenge,
  });
  assert.equal(headerId(withId.headerValue), `pay_${hash}`);
});

test("Stellar: required 402 attaches identifier from payload hash material", () => {
  const challenge = challengeDoc(STELLAR_ACCEPT, null);
  const payloadHash = "b".repeat(64);
  const withId = attachPaymentIdentifierWhenRequired(stellarBaseHeader(), {
    required: true,
    uniqueMaterial: payloadHash,
    challenge,
  });
  assert.equal(headerId(withId.headerValue), `pay_${payloadHash}`);
});

test("Hedera: required 402 attaches identifier from transactionId material", () => {
  const challenge = challengeDoc(HEDERA_ACCEPT, null);
  const txId = "0.0.98765@1704067200.123456789";
  const withId = attachPaymentIdentifierWhenRequired(hederaBaseHeader(), {
    required: true,
    uniqueMaterial: txId,
    challenge,
  });
  const id = headerId(withId.headerValue);
  assert.ok(typeof id === "string" && id.startsWith("pay_"));
  assert.ok(assertPaymentIdentifierBuildable(txId, challenge).length >= 16);
});

test("paymentPayloadEvidence records sent header with payment-identifier", () => {
  const challenge = challengeDoc(XRPL_ACCEPT, null);
  const hash = "f".repeat(64);
  const header = attachPaymentIdentifierWhenRequired(xrplBaseHeader(), {
    required: true,
    uniqueMaterial: hash,
    challenge,
  });
  const evidence = paymentPayloadEvidence(header) as { decoded: { extensions?: Record<string, unknown> } | null };
  const ext = evidence.decoded?.extensions as { "payment-identifier"?: { info?: { id?: string } } } | undefined;
  assert.equal(ext?.["payment-identifier"]?.info?.id, `pay_${hash}`);
});

test("l1-runner: non-EVM lanes use attachPaymentIdentifierWhenRequired once after sign", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const signAt = src.indexOf("try {\n    // Sign — from here on the money is live");
  const attachAt = src.indexOf("attachPaymentIdentifierWhenRequired(");
  assert.ok(signAt > 0);
  assert.ok(attachAt > signAt, "attach runs after the sign block opens");
  const attachSite = src.slice(attachAt, attachAt + 400);
  assert.match(attachSite, /required:\s*altChainPaymentIdentifier/);
  assert.match(attachSite, /solanaMemoSha256Fallback:\s*isSolana/);
  const attachCalls = src.match(/attachPaymentIdentifierWhenRequired\(/g);
  assert.equal(attachCalls?.length, 1);
  const gatewayIdx = src.indexOf("} else if (isArcGateway)");
  const gatewayBlock = src.slice(gatewayIdx, gatewayIdx + 2800);
  assert.doesNotMatch(gatewayBlock, /attachPaymentIdentifierWhenRequired\(/);
});

test("l1-runner: alt-chain unbuildable identifier stops before funds commit", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  const commitAt = src.indexOf("else payerFunds.commit(payerChain, payerOwner, amount);");
  assert.ok(commitAt > 0);
  const preCommit = src.slice(0, commitAt);
  assert.match(preCommit, /assertPaymentIdentifierPreSignReachable\(/);
  assert.match(preCommit, /altChainPaymentIdentifier/);
  assert.match(preCommit, /payment_identifier_unbuildable/);
  const identAt = preCommit.lastIndexOf("if (altChainPaymentIdentifier)");
  assert.ok(identAt > 0);
  const block = preCommit.slice(identAt, commitAt);
  assert.match(block, /spent:\s*0n/);
  assert.match(block, /releaseUnsignedReservation/);
});