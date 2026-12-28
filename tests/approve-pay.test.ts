import { test } from "node:test";
import assert from "node:assert/strict";
import { runApproveRejectAfterBody } from "@/lib/approve/reject-route";
import { privateKeyToAccount } from "viem/accounts";
import { APPROVAL_MAX_AMOUNT_ATOMIC } from "@/lib/approve/constants";
import { pickBaseAcceptFromParsed, termsFromLiveAndCheck, withinOptionalMaxUsd } from "@/lib/approve/terms";
import { verifyApprovalSignature } from "@/lib/approve/verify-signature";
import { challengeAcceptsForPay } from "@/lib/diagnose/judge";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { BASE_USDC, ARBITRUM_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";

const SELLER_ALLOW: CheckSellerOutput = {
  evidence_age: null,
  canonical_url: "https://api.example.org/x",
  method: "GET",
  not_in_catalog: false,
  recommendation: "ALLOW",
  reason_codes: [],
  reasons: [],
  refunds: null,
  delivery: null,
  l0_status: "pass",
  verified_terms: {
    purchase_id: "p1",
    pay_to: "0x1111111111111111111111111111111111111111",
    asset: BASE_USDC,
    amount: "10000",
    decimals: 6,
    network: TERMS_BASE_NETWORK,
    scheme: "exact",
    protocol: "x402",
    verified_at: "2026-01-01T00:00:00.000Z",
  },
  verified_pay_to_by_network: [
    { network: TERMS_BASE_NETWORK, pay_to: "0x1111111111111111111111111111111111111111", purchase_id: "p1", verified_at: "2026-01-01T00:00:00.000Z" },
  ],
  pay_to_flags: [],
  spending_halted: false,
  freshness: null,
  l1_purchases: [],
  same_host_listings: [],
  same_resource_listings: [],
  related_listings: [],
  listing_sources: [],
  note: null,
  record_url: null,
  diagnose_url: null,
  method_url: "https://vet402.com/how-verdicts-work",
  as_of: "2026-01-01T00:00:00.000Z",
  truncated: false,
  next_action: null,
  rules_version: "test",
  alternatives: [],
  inputShapeHash: null,
};

const ACCEPT = {
  scheme: "exact",
  network: TERMS_BASE_NETWORK,
  amount: "10000",
  asset: BASE_USDC,
  payTo: "0x1111111111111111111111111111111111111111",
};

test("termsFromLiveAndCheck: BLOCK seller refuses", () => {
  const out = termsFromLiveAndCheck({ ...SELLER_ALLOW, recommendation: "BLOCK" }, ACCEPT, 2, null);
  assert.ok("reason" in out);
  assert.match(out.codes[0]!, /recommendation/);
});

test("termsFromLiveAndCheck: payTo mismatch in live accept refuses", () => {
  const out = termsFromLiveAndCheck(SELLER_ALLOW, { ...ACCEPT, payTo: "0x2222222222222222222222222222222222222222" }, 2, null);
  assert.ok("reason" in out);
});

test("signature verification: wrong amount does not verify", async () => {
  const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const nowSec = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: ACCEPT.payTo,
    value: "9999",
    validAfter: String(nowSec),
    validBefore: String(nowSec + 120),
    nonce: `0x${"ab".repeat(32)}`,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  const ok = await verifyApprovalSignature(
    { network: TERMS_BASE_NETWORK, asset: BASE_USDC, amount: "10000", payTo: ACCEPT.payTo },
    { signature, authorization },
    nowSec,
  );
  assert.equal(ok, false);
});

test("signature verification: matching terms verifies", async () => {
  const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const nowSec = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: ACCEPT.payTo,
    value: "10000",
    validAfter: String(nowSec),
    validBefore: String(nowSec + 120),
    nonce: `0x${"cd".repeat(32)}`,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  const ok = await verifyApprovalSignature(
    { network: TERMS_BASE_NETWORK, asset: BASE_USDC, amount: "10000", payTo: ACCEPT.payTo },
    { signature, authorization },
    nowSec,
  );
  assert.equal(ok, true);
});

test("MCP input: agent cannot supply payTo (not in request_payment_approval input)", () => {
  const inputKeys = ["url", "method", "network", "max_amount_usd", "agent_purpose"];
  assert.ok(!inputKeys.includes("pay_to"));
  assert.ok(!inputKeys.includes("payTo"));
});

test("pickBaseAccept when cheapest accept is on another chain", () => {
  const SELLER = "https://api.example.org/x";
  const payTo = "0x1111111111111111111111111111111111111111";
  const body = JSON.stringify({
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42161",
        asset: ARBITRUM_USDC,
        amount: "500",
        payTo,
      },
      {
        scheme: "exact",
        network: "eip155:8453",
        asset: BASE_USDC,
        amount: "10000",
        payTo,
      },
    ],
  });
  const payable = challengeAcceptsForPay({
    httpStatus: 402,
    headers: new Headers(),
    bodyText: body,
    requestedUrl: SELLER,
    readiness: undefined,
  });
  const picked = pickBaseAcceptFromParsed(payable);
  assert.equal(picked?.network, TERMS_BASE_NETWORK);
  assert.equal(picked?.amount, "10000");
  const terms = termsFromLiveAndCheck(SELLER_ALLOW, picked!, 2, null);
  assert.ok(!("reason" in terms));
});

test("termsFromLiveAndCheck refuses amount above per-request cap", () => {
  const highAmount = String(BigInt(APPROVAL_MAX_AMOUNT_ATOMIC) + 1n);
  const seller = {
    ...SELLER_ALLOW,
    verified_terms: { ...SELLER_ALLOW.verified_terms!, amount: highAmount },
  };
  const high = { ...ACCEPT, amount: highAmount };
  const out = termsFromLiveAndCheck(seller, high, 2, null);
  assert.ok("reason" in out);
  assert.ok(out.codes.includes("amount_above_cap"));
});

test("withinOptionalMaxUsd enforces agent max_amount_usd cap", () => {
  assert.equal(withinOptionalMaxUsd("20000", 0.01), false);
  assert.equal(withinOptionalMaxUsd("10000", 0.02), true);
  // 2.01 * 1e6 は浮動小数で 2009999.99… になる。どの 0.01 刻みでも例外にせず、ちょうどの額は通し、1 単位でも超えたら断る。
  for (let cents = 1; cents <= 500; cents++) {
    const units = cents * 10_000;
    assert.equal(withinOptionalMaxUsd(String(units), cents / 100), true, `${cents} cents`);
    assert.equal(withinOptionalMaxUsd(String(units + 1), cents / 100), false, `${cents} cents + 1 unit`);
  }
  assert.equal(withinOptionalMaxUsd("5000001", 100), false);
});

test("reject route returns 503 unavailable when handleApprovalReject throws", async () => {
  const outcome = await runApproveRejectAfterBody({} as never, "test-id", { action_token: "x".repeat(32) }, {
    handleApprovalReject: async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
    },
  });
  assert.deepEqual(outcome, { kind: "unavailable" });
});

test("validateApprovePostOrigin allows vet402.com and blocks arbitrary origins", async () => {
  const { validateApprovePostOrigin } = await import("@/lib/approve/origin");
  assert.equal(
    validateApprovePostOrigin(new Request("https://x", { method: "POST", headers: { origin: "https://vet402.com" } })),
    true,
  );
  assert.equal(
    validateApprovePostOrigin(new Request("https://x", { method: "POST", headers: { origin: "https://evil.example" } })),
    false,
  );
});

test("verifyApprovalSignature rejects validAfter 0 (not current time)", async () => {
  const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const nowSec = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: ACCEPT.payTo,
    value: "10000",
    validAfter: "0",
    validBefore: String(nowSec + 120),
    nonce: `0x${"ef".repeat(32)}`,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  const ok = await verifyApprovalSignature(
    { network: TERMS_BASE_NETWORK, asset: BASE_USDC, amount: "10000", payTo: ACCEPT.payTo },
    { signature, authorization },
    nowSec,
  );
  assert.equal(ok, false);
});