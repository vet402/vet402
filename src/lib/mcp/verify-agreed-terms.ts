import { verifyAgreedTermsCapture } from "@/lib/protect/agreed-terms/verify";
import { protectAgreedTermsEnabled } from "@/lib/protect/config";
import type { AgreedTermsVerifyResponse, SignedAgreedTermsV1 } from "@/lib/protect/agreed-terms/types";

export type VerifyAgreedTermsMcpArgs = {
  agreed_terms: SignedAgreedTermsV1;
  capture_amount_base: string;
  payment_info_max_amount_base: string;
  payment_info_hash?: string;
  chain_id?: string;
};

export async function runVerifyAgreedTerms(
  args: VerifyAgreedTermsMcpArgs,
  options?: { now_unix?: number },
): Promise<AgreedTermsVerifyResponse | { error: "agreed_terms_disabled" | "invalid_request" }> {
  if (!protectAgreedTermsEnabled()) {
    return { error: "agreed_terms_disabled" };
  }
  try {
    return await verifyAgreedTermsCapture({
      terms: args.agreed_terms,
      capture_amount_base: BigInt(args.capture_amount_base),
      payment_info_max_amount_base: BigInt(args.payment_info_max_amount_base),
      payment_info_hash: args.payment_info_hash,
      chain_id: args.chain_id,
      now_unix: options?.now_unix ?? Math.floor(Date.now() / 1000),
    });
  } catch {
    return { error: "invalid_request" };
  }
}