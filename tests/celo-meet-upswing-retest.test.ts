// Meet / Upswing Celo seller-retest fixtures (2026-12-24). No network I/O.
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { verifyTypedData } from "viem";
import {
  BASE_CAIP2,
  BASE_USDC,
  CELO_CAIP2,
  CELO_CHAIN,
  CELO_USDC,
  buildAuthorization,
  encodePaymentHeader,
  parseChallenge,
  selectAccept,
  signX402Payment,
} from "@/lib/observatory/x402-payer";
import {
  sellerRequestAccepts,
  sellerRequestGateOf,
  validateSellerRequest402,
} from "@/lib/observatory/seller-retest";
import { checkOfferReceipt } from "@/lib/observatory/offer-receipt";
import { x402ChallengeEvidence } from "@/lib/observatory/purchase-evidence";

const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const account = privateKeyToAccount(TEST_PK);

const MEET_PAYTO = "0xD452eed08e545d186c8a87e4c9001fc08A60Bab7";
const UPSWING_PAYTO = "0x4d9E88F9bA578d546cdb620219f8F519fF11B1c0";
const CELO_USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";

function withEnv<T>(name: string, value: string | undefined, fn: () => T): T {
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

const withCeloFlag = <T>(fn: () => T) => withEnv("OBSERVATORY_CELO_L1_ENABLED", "true", fn);

const meet402Body = () =>
  JSON.stringify({
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "celo",
        maxAmountRequired: "1000",
        resource: "https://usemeet.website/x402/rates",
        payTo: MEET_PAYTO,
        maxTimeoutSeconds: 60,
        asset: CELO_USDT,
        extra: { name: "Tether USD", version: "1" },
      },
      {
        scheme: "exact",
        network: "celo",
        maxAmountRequired: "1000",
        resource: "https://usemeet.website/x402/rates",
        payTo: MEET_PAYTO,
        maxTimeoutSeconds: 60,
        asset: CELO_USDC,
        extra: { name: "USDC", version: "2" },
      },
    ],
  });

const upswing402Header = () => {
  const doc = {
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42220",
        amount: "5000",
        asset: CELO_USDT,
        payTo: UPSWING_PAYTO,
        maxTimeoutSeconds: 300,
        extra: { name: "Tether USD", version: "1" },
      },
      {
        scheme: "exact",
        network: "eip155:42220",
        amount: "5000",
        asset: "0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771",
        payTo: UPSWING_PAYTO,
        maxTimeoutSeconds: 300,
        extra: { name: "wBRL", version: "1", assetTransferMethod: "permit2" },
      },
      {
        scheme: "exact",
        network: "eip155:42220",
        amount: "5000",
        asset: CELO_USDC,
        payTo: UPSWING_PAYTO,
        maxTimeoutSeconds: 300,
        extra: {
          name: "USDC",
          version: "2",
          assetTransferMethod: "eip3009",
          symbol: "USDC",
          decimals: 6,
        },
      },
    ],
  };
  return Buffer.from(JSON.stringify(doc)).toString("base64");
};

/** The signature covers exactly the approved transfer: Celo USDC on chain 42220, this payee, this amount. */
async function assertSignedApprovedTransfer(input: {
  signature: string;
  authorization: ReturnType<typeof buildAuthorization>;
  payTo: string;
  value: string;
}) {
  const { signature, authorization } = input;
  assert.equal(CELO_CHAIN.chainId, 42220);
  assert.equal(authorization.to.toLowerCase(), input.payTo.toLowerCase());
  assert.equal(String(authorization.value), input.value);
  const ok = await verifyTypedData({
    address: account.address,
    domain: {
      name: CELO_CHAIN.eip712Name,
      version: CELO_CHAIN.eip712Version,
      chainId: 42220,
      verifyingContract: CELO_USDC as `0x${string}`,
    },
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
      from: authorization.from as `0x${string}`,
      to: input.payTo as `0x${string}`,
      value: BigInt(input.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
    signature: signature as `0x${string}`,
  });
  assert.equal(ok, true);
}

test("Meet v1: parse, validate, pick USDC, sign, X-PAYMENT network celo", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const req = SELLER_RETEST_REQUESTS.find((r) => r.id === "meet-2026-12-24-celo-rates");
  assert.ok(req);
  const gate = sellerRequestGateOf(req!);
  const challenge = parseChallenge({ bodyText: meet402Body(), headers: new Headers() });
  assert.ok(challenge);
  assert.equal(challenge!.x402Version, 1);
  assert.equal(challenge!.accepts[0]?.network, CELO_CAIP2);
  assert.equal(challenge!.accepts[0]?.networkAsWritten, "celo");

  const verdict = validateSellerRequest402(challenge!, gate);
  assert.equal(verdict.ok, true);
  const picked = sellerRequestAccepts(challenge!.accepts, gate);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.asset.toLowerCase(), CELO_USDC.toLowerCase());
  assert.equal(picked[0]?.amount, "1000");
  assert.equal(picked[0]?.payTo, MEET_PAYTO);

  await withCeloFlag(async () => {
    // The purchase signs what selectAccept returns, so the envelope is built from that and not from the parsed accept.
    const accept = selectAccept(picked, { declaredAmount: null, declaredPayTo: null, preferNetworks: [CELO_CAIP2] }).accept;
    assert.ok(accept);
    const authorization = buildAuthorization({
      from: account.address,
      to: accept.payTo,
      value: accept.amount,
      nowSec: 1_760_000_000,
      maxTimeoutSeconds: 60,
    });
    const { signature } = await signX402Payment({ account, accept: accept, authorization });
    await assertSignedApprovedTransfer({ signature, authorization, payTo: MEET_PAYTO, value: "1000" });
    const header = encodePaymentHeader({
      x402Version: 1,
      accept: accept,
      payload: { signature, authorization },
      resourceUrl: req!.url,
    });
    assert.equal(header.headerName, "X-PAYMENT");
    const decoded = JSON.parse(Buffer.from(header.headerValue, "base64").toString());
    assert.equal(decoded.network, "celo");
  });
});

test("Upswing v2: PAYMENT-REQUIRED header, third accept USDC, CAIP-2 in v2 envelope", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const req = SELLER_RETEST_REQUESTS.find((r) => r.id === "upswing-2026-12-24-celo-fx-quote");
  assert.ok(req);
  const gate = sellerRequestGateOf(req!);
  const challenge = parseChallenge({
    bodyText: "",
    headers: new Headers({ "PAYMENT-REQUIRED": upswing402Header() }),
  });
  assert.ok(challenge);
  assert.equal(challenge!.x402Version, 2);
  const verdict = validateSellerRequest402(challenge!, gate);
  assert.equal(verdict.ok, true);
  const picked = sellerRequestAccepts(challenge!.accepts, gate);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.network, CELO_CAIP2);
  assert.equal(picked[0]?.networkAsWritten, "eip155:42220");
  assert.equal(picked[0]?.amount, "5000");
  assert.equal(picked[0], challenge!.accepts[2], "the third accept, which is the only Celo USDC one");
  assert.equal(picked[0]?.asset, CELO_USDC);

  await withCeloFlag(async () => {
    const selected = selectAccept(picked, { declaredAmount: null, declaredPayTo: null, preferNetworks: [CELO_CAIP2] }).accept;
    assert.deepEqual(selected, picked[0]);
    const authorization = buildAuthorization({
      from: account.address,
      to: picked[0]!.payTo,
      value: picked[0]!.amount,
      nowSec: 1_760_000_000,
      maxTimeoutSeconds: 300,
    });
    const { signature } = await signX402Payment({ account, accept: picked[0]!, authorization });
    await assertSignedApprovedTransfer({ signature, authorization, payTo: UPSWING_PAYTO, value: "5000" });
    const header = encodePaymentHeader({
      x402Version: 2,
      accept: picked[0]!,
      payload: { signature, authorization },
      resourceUrl: req!.url,
    });
    const decoded = JSON.parse(Buffer.from(header.headerValue, "base64").toString());
    assert.equal(decoded.accepted.network, "eip155:42220");
    assert.equal(decoded.accepted.amount, "5000");
    assert.equal(decoded.accepted.payTo, UPSWING_PAYTO);
  });
});

test("Meet negatives: wrong network spellings, payTo, amount, USDT-only", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const gate = sellerRequestGateOf(SELLER_RETEST_REQUESTS.find((r) => r.id === "meet-2026-12-24-celo-rates")!);
  const base = JSON.parse(meet402Body()) as { accepts: Record<string, unknown>[] };
  for (const network of ["Celo", "celo-sepolia", "celo-alfajores"]) {
    const accepts = base.accepts.map((a) => ({ ...a, network }));
    const c = parseChallenge({ bodyText: JSON.stringify({ x402Version: 1, accepts }), headers: new Headers() });
    assert.ok(c);
    assert.equal(validateSellerRequest402(c!, gate).ok, false, network);
  }
  const cPayTo = parseChallenge({
    bodyText: JSON.stringify({
      x402Version: 1,
      accepts: base.accepts.map((a) => ({ ...a, payTo: "0x1111111111111111111111111111111111111111" })),
    }),
    headers: new Headers(),
  });
  assert.equal(validateSellerRequest402(cPayTo!, gate).ok, false);
  const cAmt = parseChallenge({
    bodyText: JSON.stringify({
      x402Version: 1,
      accepts: base.accepts.map((a) => ({ ...a, maxAmountRequired: "2000" })),
    }),
    headers: new Headers(),
  });
  assert.equal(validateSellerRequest402(cAmt!, gate).ok, false);
  const usdtOnly = parseChallenge({
    bodyText: JSON.stringify({ x402Version: 1, accepts: [base.accepts[0]] }),
    headers: new Headers(),
  });
  assert.equal(validateSellerRequest402(usdtOnly!, gate).ok, false);
});

test("Base encodePaymentHeader v1 and v2 stay unchanged", () => {
  const authorization = buildAuthorization({
    from: account.address,
    to: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    value: "3000",
    nowSec: 1_755_000_000,
    maxTimeoutSeconds: 300,
  });
  const payload = { signature: "0x" + "ab".repeat(65), authorization };
  const accept = {
    scheme: "exact" as const,
    network: BASE_CAIP2,
    networkAsWritten: "base",
    amount: "3000",
    asset: BASE_USDC,
    payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    maxTimeoutSeconds: 300,
    extra: { name: "USD Coin", version: "2" },
  };
  const v2 = encodePaymentHeader({ x402Version: 2, accept, payload, resourceUrl: "https://svc.example/api" });
  const decoded2 = JSON.parse(Buffer.from(v2.headerValue, "base64").toString());
  assert.equal(v2.headerName, "PAYMENT-SIGNATURE");
  assert.equal(decoded2.accepted.network, "eip155:8453");
  assert.equal(decoded2.accepted.amount, "3000");
  const v1 = encodePaymentHeader({ x402Version: 1, accept, payload, resourceUrl: "https://svc.example/api" });
  const decoded1 = JSON.parse(Buffer.from(v1.headerValue, "base64").toString());
  assert.equal(v1.headerName, "X-PAYMENT");
  assert.equal(decoded1.network, "base");
  // The whole headers, as encodePaymentHeader wrote them before networkAsWritten existed.
  assert.deepEqual(decoded1, { x402Version: 1, scheme: "exact", network: "base", payload });
  assert.deepEqual(decoded2, {
    x402Version: 2,
    resource: { url: "https://svc.example/api" },
    accepted: {
      scheme: "exact",
      network: BASE_CAIP2,
      amount: "3000",
      asset: BASE_USDC,
      payTo: accept.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
    },
    payload,
  });
});

test("an offer receipt with network celo matches a purchase on eip155:42220 and not one on Base", async () => {
  const extensions = {
    info: {
      receipt: {
        format: "eip712",
        signature: "0x" + "00".repeat(65),
        payload: {
          version: 1,
          network: "celo",
          resourceUrl: "https://usemeet.website/x402/rates",
          payer: account.address,
          issuedAt: 1,
          transaction: `0x${"ab".repeat(32)}`,
        },
      },
    },
  };
  for (const [network, want] of [[CELO_CAIP2, "match"], [BASE_CAIP2, "mismatch"]] as const) {
    const check = await checkOfferReceipt(extensions, {
      resourceUrls: ["https://usemeet.website/x402/rates"],
      payer: account.address,
      network,
    });
    assert.equal(check.receipt, "present");
    assert.equal(check.receipt === "present" ? check.network : null, want, network);
  }
});

test("a networkAsWritten field sent by the seller is dropped, for another chain and for another name of the same chain", () => {
  const body = JSON.parse(meet402Body()) as { accepts: Record<string, unknown>[] };
  for (const [network, sent] of [["celo", "base"], ["celo", "eip155:42220"], ["eip155:42220", "celo"]] as const) {
    const c = parseChallenge({
      bodyText: JSON.stringify({ x402Version: 1, accepts: body.accepts.map((a) => ({ ...a, network, networkAsWritten: sent })) }),
      headers: new Headers(),
    });
    assert.deepEqual(c!.accepts.map((a) => [a.network, a.networkAsWritten]), [[CELO_CAIP2, network], [CELO_CAIP2, network]]);
  }
});

test("the purchase record of a Meet 402 keeps the seller's document and leaves out our networkAsWritten note", () => {
  const parsed = parseChallenge({ bodyText: meet402Body(), headers: new Headers() });
  assert.ok(parsed);
  const accept = parsed.accepts.find((a) => a.asset === CELO_USDC);
  assert.equal(accept?.networkAsWritten, "celo");
  const record = JSON.parse(
    JSON.stringify(x402ChallengeEvidence({ httpStatus: 402, headers: new Headers(), bodyText: meet402Body(), selectedAccept: accept })),
  );
  assert.equal(record.selectedAccept.network, CELO_CAIP2);
  assert.equal("networkAsWritten" in record.selectedAccept, false);
  assert.equal(record.document.accepts[1].network, "celo");
});
