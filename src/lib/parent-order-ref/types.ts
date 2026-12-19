import type { Hex } from "viem";
import type { ParentOrderRefReasonCode } from "@/lib/parent-order-ref/reason-codes";

/** 2.1.0 candidate: salt-only parent linkage on SettleRequest (no raw parent paymentInfoHash). */
export type ParentOrderRefV1 = {
  type: "parent_order_ref.v1";
  parent_commitment: Hex;
  subcontract_bind: {
    child_payment_info_hash: Hex;
    parent_commitment: Hex;
    role: "subcontract";
    issued_at: number;
    signature: Hex;
  };
  subcontractor_agent: Hex;
};

export type VerifyParentOrderRefRequest = {
  child_payment_info_hash: Hex;
  parent_order_ref: Omit<ParentOrderRefV1, "type">;
  chain_id: number;
  parent_reveal?: {
    parent_payment_info_hash: Hex;
    parent_chain_hash: Hex;
    salt: Hex;
  };
  max_bind_age_seconds?: number;
};

export type VerifyParentOrderRefResponse = {
  valid: boolean;
  reason_code: ParentOrderRefReasonCode;
  checked_at: string;
  /** Committed parent linkage only; raw parent hashes are never returned. */
  parent_commitment: Hex;
};