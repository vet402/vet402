// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-agreed-terms.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGREED_TERMS_EIP712_DOMAIN_NAME,
  AGREED_TERMS_EIP712_TYPES,
  agreedTermsTypedDataDomain,
  type AgreedTermsEip712Message,
} from "@/lib/protect/agreed-terms/eip712";
import { verifyAgreedTermsCapture } from "@/lib/protect/agreed-terms/verify";
import type { SignedAgreedTermsV1 } from "@/lib/protect/agreed-terms/types";
import { protectAgreedTermsEnabled } from "@/lib/protect/config";
import { runVerifyAgreedTerms } from "@/lib/mcp/verify-agreed-terms";

const BUYER = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const SELLER = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);

const PAYMENT_HASH = `0x${"11".repeat(32)}` as const;
const DECL_HASH = `0x${"22".repeat(32)}` as const;
const QUOTE_REF = `0x${"33".repeat(32)}` as const;
const CHAIN_ID = 8453n;
const NOW = 1_700_000_000;
const DEADLINE = NOW + 3600;
const PRICE = 900_000n;
const MAX_AMOUNT = 1_000_000n;
const CAPTURE = 850_000n;

async function signTerms(
  overrides: Partial<AgreedTermsEip712Message> = {},
  opts?: { buyerKey?: typeof BUYER; sellerKey?: typeof SELLER },
): Promise<SignedAgreedTermsV1> {
  const message: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH,
    price: PRICE,
    declarationHash: DECL_HASH,
    deadline: BigInt(DEADLINE),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: QUOTE_REF,
    chainId: CHAIN_ID,
    ...overrides,
  };
  const domain = agreedTermsTypedDataDomain(message.chainId);
  const buyerKey = opts?.buyerKey ?? BUYER;
  const sellerKey = opts?.sellerKey ?? SELLER;
  const buyer_signature = await buyerKey.signTypedData({
    domain,
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message,
  });
  const seller_signature = await sellerKey.signTypedData({
    domain,
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message,
  });
  return {
    type: "agreed_terms.v1",
    message: {
      paymentInfoHash: message.paymentInfoHash,
      price: message.price.toString(),
      declarationHash: message.declarationHash,
      deadline: message.deadline.toString(),
      buyerAgent: message.buyerAgent,
      sellerAgreementKey: message.sellerAgreementKey,
      quoteRef: message.quoteRef,
      chainId: message.chainId.toString(),
    },
    buyer_signature,
    seller_signature,
  };
}

test("public agreed_terms.v1.json and verify_agreed_terms_io.v1.json match spec ids", () => {
  const agreed = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/agreed_terms.v1.json"), "utf8"),
  ) as { $id?: string };
  const io = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/verify_agreed_terms_io.v1.json"), "utf8"),
  ) as { $id?: string };
  assert.equal(agreed.$id, "https://vet402.com/schemas/agreed_terms.v1.json");
  assert.equal(io.$id, "https://vet402.com/schemas/verify_agreed_terms_io.v1.json");
});

test("EIP-712 domain name is Vet402AgreedTerms (separate from delivery domains)", () => {
  assert.equal(AGREED_TERMS_EIP712_DOMAIN_NAME, "Vet402AgreedTerms");
  assert.equal(agreedTermsTypedDataDomain(8453n).name, "Vet402AgreedTerms");
});

test("valid dual signatures and capture bounds → agreed_terms_valid", async () => {
  const terms = await signTerms();
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "agreed_terms_valid");
  assert.equal(out.within_price_bounds, true);
});

test("expired deadline → E_QUOTE_EXPIRED / agreed_terms_expired", async () => {
  const terms = await signTerms({ deadline: BigInt(NOW - 1) });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_expired");
  assert.equal(out.protect_error_code, "E_QUOTE_EXPIRED");
});

test("capture exceeds agreed price → fail closed", async () => {
  const terms = await signTerms();
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: PRICE + 1n,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_capture_exceeds_price");
});

test("agreed price exceeds payment max → fail closed", async () => {
  const terms = await signTerms({ price: MAX_AMOUNT + 1n });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_price_exceeds_max");
});

test("wrong buyer signature → agreed_terms_buyer_signature_invalid", async () => {
  const other = privateKeyToAccount(
    "0x59c6995e998f97a5a004497654fba5d805eecdea0bf408aa7e3e0aa7c9d4cf26",
  );
  const terms = await signTerms({}, { buyerKey: other });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.reason_code, "agreed_terms_buyer_signature_invalid");
  assert.equal(out.protect_error_code, "E_SIGNATURE");
});

test("wrong seller signature → agreed_terms_seller_signature_invalid", async () => {
  const other = privateKeyToAccount(
    "0xdf57089febbacf7ba9bcbe9a4da8e72a658af66420347a19a780eca598f8627f",
  );
  const terms = await signTerms({}, { sellerKey: other });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.reason_code, "agreed_terms_seller_signature_invalid");
});

test("PROTECT_AGREED_TERMS_ENABLED defaults false and MCP helper returns disabled", async () => {
  const prev = process.env.PROTECT_AGREED_TERMS_ENABLED;
  delete process.env.PROTECT_AGREED_TERMS_ENABLED;
  assert.equal(protectAgreedTermsEnabled(), false);
  const terms = await signTerms();
  assert.deepEqual(
    await runVerifyAgreedTerms({
      agreed_terms: terms,
      capture_amount_base: CAPTURE.toString(),
      payment_info_max_amount_base: MAX_AMOUNT.toString(),
    }),
    { error: "agreed_terms_disabled" },
  );
  if (prev === undefined) delete process.env.PROTECT_AGREED_TERMS_ENABLED;
  else process.env.PROTECT_AGREED_TERMS_ENABLED = prev;
});

test("EIP-712 domain version is 1", () => {
  assert.equal(agreedTermsTypedDataDomain(8453n).version, "1");
});

test("now equal to deadline stays valid", async () => {
  const terms = await signTerms({ deadline: BigInt(NOW) });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, true);
  assert.equal(out.reason_code, "agreed_terms_valid");
});

test("capture equal to price and price equal to max stay within bounds", async () => {
  const terms = await signTerms({ price: MAX_AMOUNT });
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: MAX_AMOUNT,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, true);
  assert.equal(out.within_price_bounds, true);
});

test("payment_info_hash mismatch → agreed_terms_payment_info_mismatch", async () => {
  const terms = await signTerms();
  const out = await verifyAgreedTermsCapture({
    terms,
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: `0x${"ff".repeat(32)}`,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_payment_info_mismatch");
});

test("delivery-domain signature does not satisfy Vet402AgreedTerms", async () => {
  const message: AgreedTermsEip712Message = {
    paymentInfoHash: PAYMENT_HASH,
    price: PRICE,
    declarationHash: DECL_HASH,
    deadline: BigInt(DEADLINE),
    buyerAgent: BUYER.address,
    sellerAgreementKey: SELLER.address,
    quoteRef: QUOTE_REF,
    chainId: CHAIN_ID,
  };
  const deliveryDomain = { name: "Vet402Delivery", version: "1", chainId: 8453 };
  const buyer_signature = await BUYER.signTypedData({
    domain: deliveryDomain,
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message,
  });
  const seller_signature = await SELLER.signTypedData({
    domain: deliveryDomain,
    types: AGREED_TERMS_EIP712_TYPES,
    primaryType: "AgreedTerms",
    message,
  });
  const out = await verifyAgreedTermsCapture({
    terms: {
      type: "agreed_terms.v1",
      message: {
        paymentInfoHash: message.paymentInfoHash,
        price: message.price.toString(),
        declarationHash: message.declarationHash,
        deadline: message.deadline.toString(),
        buyerAgent: message.buyerAgent,
        sellerAgreementKey: message.sellerAgreementKey,
        quoteRef: message.quoteRef,
        chainId: message.chainId.toString(),
      },
      buyer_signature,
      seller_signature,
    },
    capture_amount_base: CAPTURE,
    payment_info_max_amount_base: MAX_AMOUNT,
    payment_info_hash: PAYMENT_HASH,
    chain_id: "8453",
    now_unix: NOW,
  });
  assert.equal(out.valid, false);
  assert.equal(out.reason_code, "agreed_terms_buyer_signature_invalid");
});

test("PLAN_2.1.0_candidates registers P3-2 AgreedTerms and E_QUOTE_EXPIRED", () => {
  const plan = readFileSync(join(process.cwd(), "docs/PLAN_2.1.0_candidates.md"), "utf8");
  assert.match(plan, /P3-2/);
  assert.match(plan, /AgreedTerms/);
  assert.match(plan, /E_QUOTE_EXPIRED/);
  assert.match(plan, /PROTECT_AGREED_TERMS_ENABLED/);
});