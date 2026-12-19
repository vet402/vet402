import { getAddress, hashTypedData, isAddress, recoverAddress, type Hex } from "viem";
import {
  AGREED_TERMS_EIP712_TYPES,
  agreedTermsTypedDataDomain,
} from "@/lib/protect/agreed-terms/eip712";
import {
  parseAgreedTermsMessage,
  type AgreedTermsProtectErrorCode,
  type AgreedTermsReasonCode,
  type AgreedTermsVerifyResponse,
  type SignedAgreedTermsV1,
} from "@/lib/protect/agreed-terms/types";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const HEX_SIG = /^0x[0-9a-fA-F]+$/;
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;

export class AgreedTermsInvalidInput extends Error {
  readonly retryable = false;
  constructor() {
    super("invalid_request");
    this.name = "AgreedTermsInvalidInput";
  }
}

function checksumAddressOk(addr: string): boolean {
  if (addr === addr.toLowerCase()) return isAddress(addr);
  return isAddress(addr, { strict: true });
}

function isoNow(now: Date): string {
  return now.toISOString();
}

function fail(
  reason_code: AgreedTermsReasonCode,
  protect_error_code: AgreedTermsProtectErrorCode,
  now: Date,
  partial: Partial<
    Pick<
      AgreedTermsVerifyResponse,
      "within_price_bounds" | "buyer_signature_ok" | "seller_signature_ok"
    >
  > = {},
): AgreedTermsVerifyResponse {
  return {
    valid: false,
    reason_code,
    protect_error_code,
    within_price_bounds: partial.within_price_bounds ?? null,
    buyer_signature_ok: partial.buyer_signature_ok ?? null,
    seller_signature_ok: partial.seller_signature_ok ?? null,
    checked_at: isoNow(now),
  };
}

function ok(now: Date): AgreedTermsVerifyResponse {
  return {
    valid: true,
    reason_code: "agreed_terms_valid",
    protect_error_code: null,
    within_price_bounds: true,
    buyer_signature_ok: true,
    seller_signature_ok: true,
    checked_at: isoNow(now),
  };
}

async function recoverSigner(
  message: ReturnType<typeof parseAgreedTermsMessage>,
  signature: Hex,
): Promise<`0x${string}` | null> {
  if (!message) return null;
  try {
    const digest = hashTypedData({
      domain: agreedTermsTypedDataDomain(message.chainId),
      types: AGREED_TERMS_EIP712_TYPES,
      primaryType: "AgreedTerms",
      message,
    });
    return await recoverAddress({ hash: digest, signature });
  } catch {
    return null;
  }
}

export type VerifyAgreedTermsCaptureInput = {
  terms: SignedAgreedTermsV1;
  capture_amount_base: bigint;
  payment_info_max_amount_base: bigint;
  payment_info_hash?: string;
  chain_id?: string;
  now_unix: number;
};

type ParsedAgreedTerms = NonNullable<ReturnType<typeof parseAgreedTermsMessage>>;

type FormatOk = { ok: true; now: Date; parsed: ParsedAgreedTerms };
type FormatFail = { ok: false; response: AgreedTermsVerifyResponse };

export const agreedTermsVerifyStages = {
  checkFormat(input: VerifyAgreedTermsCaptureInput): FormatOk | FormatFail {
    const now = new Date(input.now_unix * 1000);
    const { terms } = input;
    if (terms.type !== "agreed_terms.v1") {
      return { ok: false, response: fail("agreed_terms_malformed", null, now) };
    }
    const m = terms.message;
    if (
      !HEX32.test(m.paymentInfoHash) ||
      !HEX32.test(m.declarationHash) ||
      !HEX32.test(m.quoteRef) ||
      !EVM_ADDR.test(m.buyerAgent) ||
      !EVM_ADDR.test(m.sellerAgreementKey) ||
      !/^[0-9]+$/.test(m.price) ||
      !/^[0-9]+$/.test(m.deadline) ||
      !/^[0-9]+$/.test(m.chainId) ||
      !HEX_SIG.test(terms.buyer_signature) ||
      !HEX_SIG.test(terms.seller_signature)
    ) {
      return { ok: false, response: fail("agreed_terms_malformed", null, now) };
    }

    const parsed = parseAgreedTermsMessage(m);
    if (!parsed) return { ok: false, response: fail("agreed_terms_malformed", null, now) };
    if (!checksumAddressOk(m.buyerAgent) || !checksumAddressOk(m.sellerAgreementKey)) {
      throw new AgreedTermsInvalidInput();
    }
    if (parsed.chainId > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { ok: false, response: fail("agreed_terms_malformed", null, now) };
    }
    return { ok: true, now, parsed };
  },

  async checkDualSignatures(
    terms: SignedAgreedTermsV1,
    parsed: ParsedAgreedTerms,
    now: Date,
  ): Promise<AgreedTermsVerifyResponse | null> {
    const buyerRecovered = await recoverSigner(parsed, terms.buyer_signature as Hex);
    const sellerRecovered = await recoverSigner(parsed, terms.seller_signature as Hex);
    const buyerOk =
      buyerRecovered !== null && getAddress(buyerRecovered) === getAddress(parsed.buyerAgent);
    const sellerOk =
      sellerRecovered !== null &&
      getAddress(sellerRecovered) === getAddress(parsed.sellerAgreementKey);

    if (!buyerOk) {
      return fail("agreed_terms_buyer_signature_invalid", "E_SIGNATURE", now, {
        buyer_signature_ok: false,
        seller_signature_ok: sellerOk ? true : false,
      });
    }
    if (!sellerOk) {
      return fail("agreed_terms_seller_signature_invalid", "E_SIGNATURE", now, {
        buyer_signature_ok: true,
        seller_signature_ok: false,
      });
    }
    return null;
  },

  checkHashAndChain(
    input: VerifyAgreedTermsCaptureInput,
    parsed: ParsedAgreedTerms,
    now: Date,
  ): AgreedTermsVerifyResponse | null {
    const m = input.terms.message;
    if (!input.payment_info_hash || !HEX32.test(input.payment_info_hash)) {
      return fail("agreed_terms_malformed", null, now);
    }
    if (input.payment_info_hash.toLowerCase() !== m.paymentInfoHash.toLowerCase()) {
      return fail("agreed_terms_payment_info_mismatch", null, now);
    }

    if (!input.chain_id || !/^[0-9]+$/.test(input.chain_id)) {
      return fail("agreed_terms_malformed", null, now);
    }
    if (BigInt(input.chain_id) !== parsed.chainId) {
      return fail("agreed_terms_chain_mismatch", null, now);
    }
    return null;
  },

  checkDeadline(
    input: VerifyAgreedTermsCaptureInput,
    parsed: ParsedAgreedTerms,
    now: Date,
  ): AgreedTermsVerifyResponse | null {
    const nowUnix = BigInt(input.now_unix);
    if (nowUnix > parsed.deadline) {
      return fail("agreed_terms_expired", "E_QUOTE_EXPIRED", now);
    }
    return null;
  },

  checkAmountBounds(
    input: VerifyAgreedTermsCaptureInput,
    parsed: ParsedAgreedTerms,
    now: Date,
  ): AgreedTermsVerifyResponse | null {
    if (input.capture_amount_base > parsed.price) {
      return fail("agreed_terms_capture_exceeds_price", "E_CAPTURE_BOUNDS", now, {
        within_price_bounds: false,
      });
    }
    if (parsed.price > input.payment_info_max_amount_base) {
      return fail("agreed_terms_price_exceeds_max", "E_CAPTURE_BOUNDS", now, {
        within_price_bounds: false,
      });
    }
    return null;
  },
};

export async function verifyAgreedTermsCapture(
  input: VerifyAgreedTermsCaptureInput,
): Promise<AgreedTermsVerifyResponse> {
  const format = agreedTermsVerifyStages.checkFormat(input);
  if (!format.ok) return format.response;

  const signatureFail = await agreedTermsVerifyStages.checkDualSignatures(
    input.terms,
    format.parsed,
    format.now,
  );
  if (signatureFail) return signatureFail;

  const hashChainFail = agreedTermsVerifyStages.checkHashAndChain(input, format.parsed, format.now);
  if (hashChainFail) return hashChainFail;

  const deadlineFail = agreedTermsVerifyStages.checkDeadline(input, format.parsed, format.now);
  if (deadlineFail) return deadlineFail;

  const boundsFail = agreedTermsVerifyStages.checkAmountBounds(input, format.parsed, format.now);
  if (boundsFail) return boundsFail;

  return ok(format.now);
}
