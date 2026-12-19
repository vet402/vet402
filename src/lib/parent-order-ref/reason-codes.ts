export const PARENT_ORDER_REF_REASON_CODES = [
  "parent_order_ref_valid",
  "parent_order_ref_disabled",
  "subcontract_signature_invalid",
  "subcontract_child_hash_mismatch",
  "parent_commitment_mismatch",
  "subcontract_role_invalid",
  "subcontract_bind_expired",
  "subcontract_bind_not_yet_valid",
  "parent_reveal_commitment_mismatch",
  "invalid_parent_order_ref_request",
] as const;

export type ParentOrderRefReasonCode = (typeof PARENT_ORDER_REF_REASON_CODES)[number];

export function isParentOrderRefReasonCode(value: string): value is ParentOrderRefReasonCode {
  return (PARENT_ORDER_REF_REASON_CODES as readonly string[]).includes(value);
}