import type { OneApprovalTerms, ValidatedOneApprovalTerms } from "./types.js";
export type TermsValidationFailure = "unknown_field" | "invalid_shape" | "unsupported_chain" | "unsupported_token" | "invalid_owner" | "invalid_spender" | "owner_equals_spender" | "invalid_total_units" | "total_units_zero" | "total_units_decimal" | "total_units_over_cap" | "total_units_uint160" | "invalid_expires_at" | "expires_in_past" | "expires_over_max_window" | "expires_uint48" | "invalid_purpose" | "purpose_empty" | "purpose_too_long" | "invalid_now";
export type TermsValidationResult = {
    ok: true;
    terms: ValidatedOneApprovalTerms;
} | {
    ok: false;
    code: TermsValidationFailure;
};
/**
 * Validate one-approval terms against the Base Sepolia table only.
 * `nowMs` is passed in so this module stays free of clocks.
 */
export declare function validateTerms(input: unknown, nowMs: number): TermsValidationResult;
/** One name for one approval. Other terms give another name, and the case of an address does not matter. */
export declare function termsId(terms: OneApprovalTerms): `0x${string}`;
/** Re-run validation on already-parsed terms (defense against mutation after freeze). */
export declare function revalidateTerms(terms: ValidatedOneApprovalTerms, nowMs: number): TermsValidationResult;
