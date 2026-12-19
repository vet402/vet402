import { z } from "zod";

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const hex40 = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hexBytes = z.string().regex(/^0x[0-9a-fA-F]+$/);
const isoDateTime = z.string().min(10);
const httpsOrigin = z
  .string()
  .max(253)
  .refine((s) => {
    try {
      const u = new URL(s);
      return u.protocol === "https:" && u.hostname.length > 0;
    } catch {
      return false;
    }
  });

export const mandateRevocationSourceSchema = z
  .object({
    kind: z.enum(["onchain_erc7710", "https_signed_list"]),
    locator: z.string().max(256),
  })
  .strict();

export const mandateV1Schema = z
  .object({
    type: z.literal("mandate.v1"),
    adapter_kind: z.enum(["erc7710", "erc7715", "ap2_intent_v0"]),
    chain_id: z.string().regex(/^[a-z0-9-]+:[a-zA-Z0-9-]+$/),
    nonce: hex32,
    principal_commitment: hex32,
    delegate_agent: hex40,
    disclosure_mode: z.enum(["minimal", "zk_range_proof"]),
    proof_system: z.enum(["none", "groth16_bn254", "bulletproofs_ristretto255", "plonk_bn254"]),
    budget_commitment: hex32,
    zk_proof_hex: hexBytes.nullable(),
    allowed_origins_hash: hex32.nullable(),
    requires_refundability: z.boolean(),
    revocation_source: mandateRevocationSourceSchema,
    issued_at: isoDateTime,
    expires_at: isoDateTime,
    signature: hexBytes,
  })
  .strict();

export type MandateV1 = z.infer<typeof mandateV1Schema>;

export const verifyMandateReasonCodeSchema = z.enum([
  "mandate_valid",
  "mandate_expired",
  "mandate_revoked",
  "mandate_signature_invalid",
  "mandate_budget_exceeded",
  "mandate_origin_disallowed",
  "mandate_zk_proof_invalid",
  "revocation_check_unavailable",
  // SPEC_GAP: spec_v2.2.md §4.4 lines 880-891 list none of the codes below.
  "mandate_budget_unverified",
  "mandate_nonce_reused",
  "mandate_nonce_check_unavailable",
  "mandate_not_yet_valid",
  "mandate_datetime_invalid",
]);

export type VerifyMandateReasonCode = z.infer<typeof verifyMandateReasonCodeSchema>;

export type VerifyMandateResponse = {
  valid: boolean;
  revoked: boolean | null;
  within_budget: boolean | null;
  origin_allowed: boolean | null;
  requires_refundability: boolean;
  reason_code: VerifyMandateReasonCode;
  checked_at: string;
};

export const verifyMandateInputSchema = z
  .object({
    mandate: mandateV1Schema,
    requested_amount_base: z.string().regex(/^[0-9]+$/),
    target_origin: httpsOrigin,
  })
  .strict();