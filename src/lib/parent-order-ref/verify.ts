import { verifyTypedData, type Hex } from "viem";
import { z } from "zod";
import { computeParentCommitment, isBytes32Hex } from "@/lib/parent-order-ref/commitment";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import {
  SUBCONTRACT_BIND_ROLE,
  SUBCONTRACT_BIND_TYPES,
  subcontractBindDomain,
} from "@/lib/parent-order-ref/eip712";
import type { ParentOrderRefReasonCode } from "@/lib/parent-order-ref/reason-codes";
import type { VerifyParentOrderRefRequest, VerifyParentOrderRefResponse } from "@/lib/parent-order-ref/types";

const bytes32 = z.string().refine((v) => isBytes32Hex(v), "expected 0x-prefixed 32-byte hex");
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hexSig = z.string().regex(/^0x[0-9a-fA-F]+$/);

export const verifyParentOrderRefRequestSchema = z.object({
  child_payment_info_hash: bytes32,
  parent_order_ref: z
    .object({
      parent_commitment: bytes32,
      subcontract_bind: z
        .object({
          child_payment_info_hash: bytes32,
          parent_commitment: bytes32,
          role: z.literal("subcontract"),
          issued_at: z.number().int().nonnegative(),
          signature: hexSig,
        })
        .strict(),
      subcontractor_agent: address,
    })
    .strict(),
  chain_id: z.number().int().positive(),
  parent_reveal: z
    .object({
      parent_payment_info_hash: bytes32,
      parent_chain_hash: bytes32,
      salt: bytes32,
    })
    .strict()
    .optional(),
  max_bind_age_seconds: z.number().int().positive().max(2_592_000).optional(),
});

export const DEFAULT_MAX_BIND_AGE_SECONDS = 604_800;
export const MAX_ISSUED_AT_FUTURE_SKEW_SECONDS = 300;

export type VerifyParentOrderRefCoreInput = VerifyParentOrderRefRequest & { nowUnix?: number };

function response(
  valid: boolean,
  reason_code: ParentOrderRefReasonCode,
  parent_commitment: Hex,
  checked_at: string,
): VerifyParentOrderRefResponse {
  return { valid, reason_code, parent_commitment, checked_at };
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
  if (bind.role !== SUBCONTRACT_BIND_ROLE) {
    return response(false, "subcontract_role_invalid", parentCommitment, checked_at);
  }
  if (bind.issued_at > nowUnix + MAX_ISSUED_AT_FUTURE_SKEW_SECONDS) {
    return response(false, "subcontract_bind_not_yet_valid", parentCommitment, checked_at);
  }
  const maxAge = req.max_bind_age_seconds ?? DEFAULT_MAX_BIND_AGE_SECONDS;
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