import type { AgreedTermsEip712Message } from "@/lib/protect/agreed-terms/eip712";

export type AgreedTermsWireMessage = {
  paymentInfoHash: string;
  price: string;
  declarationHash: string;
  deadline: string;
  buyerAgent: string;
  sellerAgreementKey: string;
  quoteRef: string;
  chainId: string;
};

export type SignedAgreedTermsV1 = {
  type: "agreed_terms.v1";
  message: AgreedTermsWireMessage;
  buyer_signature: string;
  seller_signature: string;
};

export const AGREED_TERMS_REASON_CODES = [
  "agreed_terms_valid",
  "agreed_terms_expired",
  "agreed_terms_buyer_signature_invalid",
  "agreed_terms_seller_signature_invalid",
  "agreed_terms_capture_exceeds_price",
  "agreed_terms_price_exceeds_max",
  "agreed_terms_payment_info_mismatch",
  "agreed_terms_chain_mismatch",
  "agreed_terms_disabled",
  "agreed_terms_malformed",
] as const;

export type AgreedTermsReasonCode = (typeof AGREED_TERMS_REASON_CODES)[number];

export const AGREED_TERMS_PROTECT_ERROR_CODES = [
  null,
  "E_QUOTE_EXPIRED",
  "E_SIGNATURE",
  "E_CAPTURE_BOUNDS",
] as const;

export type AgreedTermsProtectErrorCode = (typeof AGREED_TERMS_PROTECT_ERROR_CODES)[number];

export type AgreedTermsVerifyResponse = {
  valid: boolean;
  reason_code: AgreedTermsReasonCode;
  protect_error_code: AgreedTermsProtectErrorCode;
  within_price_bounds: boolean | null;
  buyer_signature_ok: boolean | null;
  seller_signature_ok: boolean | null;
  checked_at: string;
};

export function parseAgreedTermsMessage(wire: AgreedTermsWireMessage): AgreedTermsEip712Message | null {
  try {
    const chainId = BigInt(wire.chainId);
    const price = BigInt(wire.price);
    const deadline = BigInt(wire.deadline);
    if (chainId <= 0n || price < 0n || deadline < 0n) return null;
    return {
      paymentInfoHash: wire.paymentInfoHash as `0x${string}`,
      price,
      declarationHash: wire.declarationHash as `0x${string}`,
      deadline,
      buyerAgent: wire.buyerAgent as `0x${string}`,
      sellerAgreementKey: wire.sellerAgreementKey as `0x${string}`,
      quoteRef: wire.quoteRef as `0x${string}`,
      chainId,
    };
  } catch {
    return null;
  }
}