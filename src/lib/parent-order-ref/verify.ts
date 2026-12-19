import { verifyTypedData, type Hex } from "viem";
import type { z } from "zod";
import { computeParentCommitment } from "@/lib/parent-order-ref/commitment";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import {
  SUBCONTRACT_BIND_TYPES,
  subcontractBindDomain,
} from "@/lib/parent-order-ref/eip712";
import type { ParentOrderRefReasonCode } from "@/lib/parent-order-ref/reason-codes";
import {
  DEFAULT_MAX_BIND_AGE_SECONDS,
  MAX_ISSUED_AT_FUTURE_SKEW_SECONDS,
  verifyParentOrderRefRequestSchema,
} from "@/lib/parent-order-ref/schema";
import type { VerifyParentOrderRefRequest, VerifyParentOrderRefResponse } from "@/lib/parent-order-ref/types";

export { DEFAULT_MAX_BIND_AGE_SECONDS, MAX_ISSUED_AT_FUTURE_SKEW_SECONDS, verifyParentOrderRefRequestSchema };

export type VerifyParentOrderRefCoreInput = VerifyParentOrderRefRequest & { nowUnix?: number };

function response(
  valid: boolean,
  reason_code: ParentOrderRefReasonCode,
  parent_commitment: Hex,
  checked_at: string,
): VerifyParentOrderRefResponse {
  return { valid, reason_code, parent_commitment, checked_at };
}

function bindAgeSeconds(requested: number | undefined): number {
  if (requested === undefined) return DEFAULT_MAX_BIND_AGE_SECONDS;
  return Math.min(requested, DEFAULT_MAX_BIND_AGE_SECONDS);
}

export async function verifyParentOrderRef(
  raw: unknown,
  options?: { nowUnix?: number; ignoreEnabledGate?: boolean },
): Promise<VerifyParentOrderRefResponse | { error: "parent_order_ref_disabled" | "invalid_request" }> {
  if (!options?.ignoreEnabledGate && !parentOrderRefEnabled()) {
    return { error: "parent_order_ref_disabled" };
  }
  const parsed = verifyParentOrderRefRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: "invalid_request" };
  }
  return verifyParentOrderRefParsed(parsed.data, options?.nowUnix);
}

export async function verifyParentOrderRefParsed(
  req: z.infer<typeof verifyParentOrderRefRequestSchema>,
  nowUnix = Math.floor(Date.now() / 1000),
): Promise<VerifyParentOrderRefResponse> {
  const checked_at = new Date(nowUnix * 1000).toISOString();
  const bind = req.parent_order_ref.subcontract_bind;
  const parentCommitment = req.parent_order_ref.parent_commitment as Hex;

  if (bind.parent_commitment.toLowerCase() !== parentCommitment.toLowerCase()) {
    return response(false, "parent_commitment_mismatch", parentCommitment, checked_at);
  }
  if (bind.child_payment_info_hash.toLowerCase() !== req.child_payment_info_hash.toLowerCase()) {
    return response(false, "subcontract_child_hash_mismatch", parentCommitment, checked_at);
  }
  if (bind.issued_at > nowUnix + MAX_ISSUED_AT_FUTURE_SKEW_SECONDS) {
    return response(false, "subcontract_bind_not_yet_valid", parentCommitment, checked_at);
  }
  const maxAge = bindAgeSeconds(req.max_bind_age_seconds);
  if (nowUnix - bind.issued_at > maxAge) {
    return response(false, "subcontract_bind_expired", parentCommitment, checked_at);
  }

  if (req.parent_reveal) {
    const expected = computeParentCommitment({
      parentPaymentInfoHash: req.parent_reveal.parent_payment_info_hash as Hex,
      parentChainHash: req.parent_reveal.parent_chain_hash as Hex,
      salt: req.parent_reveal.salt as Hex,
    });
    if (expected.toLowerCase() !== parentCommitment.toLowerCase()) {
      return response(false, "parent_reveal_commitment_mismatch", parentCommitment, checked_at);
    }
  }

  let sigValid = false;
  try {
    sigValid = await verifyTypedData({
      address: req.parent_order_ref.subcontractor_agent as Hex,
      domain: subcontractBindDomain(req.chain_id),
      types: SUBCONTRACT_BIND_TYPES,
      primaryType: "SubcontractBind",
      message: {
        childPaymentInfoHash: bind.child_payment_info_hash as Hex,
        parentCommitment: bind.parent_commitment as Hex,
        role: bind.role,
        issuedAt: BigInt(bind.issued_at),
      },
      signature: bind.signature as Hex,
    });
  } catch {
    return response(false, "subcontract_signature_invalid", parentCommitment, checked_at);
  }
  if (!sigValid) {
    return response(false, "subcontract_signature_invalid", parentCommitment, checked_at);
  }

  return response(true, "parent_order_ref_valid", parentCommitment, checked_at);
}

export function assertParentOrderRefPrivacy(responseBody: VerifyParentOrderRefResponse): void {
  const json = JSON.stringify(responseBody);
  if (json.includes("parent_payment_info_hash") || json.includes("parent_chain_hash")) {
    throw new Error("parent_order_ref response must not leak raw parent hashes");
  }
}
