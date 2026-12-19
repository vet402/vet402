import { z } from "zod";
import { VERIFY_MANDATE_REASON_CODES } from "./reason-codes";

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const hex40 = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

/** EOA ECDSA signatures are 65 bytes. */
export const MANDATE_SIGNATURE_MIN_BYTES = 65;
/**
 * ERC-1271 contract signatures can be longer than 65 bytes. 8192 bytes covers
 * a large Safe owner set (65 bytes per owner plus framing) and still rejects
 * unbounded hex before recover or EIP-712 hashing.
 */
export const MANDATE_SIGNATURE_MAX_BYTES = 8192;
/**
 * groth16_bn254 proofs are a few hundred bytes. 4096 bytes leaves encoding room
 * and stops unbounded zk_proof_hex from entering EIP-712 hashing.
 */
export const MANDATE_ZK_PROOF_MAX_BYTES = 4096;

function hexByteLength(value: string): number {
  return (value.length - 2) / 2;
}

const hexBytes = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .refine((value) => hexByteLength(value) <= MANDATE_ZK_PROOF_MAX_BYTES);

const signatureHex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .refine((value) => {
    const n = hexByteLength(value);
    return n >= MANDATE_SIGNATURE_MIN_BYTES && n <= MANDATE_SIGNATURE_MAX_BYTES;
  });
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
    signature: signatureHex,
  })
  .strict();

export type MandateV1 = z.infer<typeof mandateV1Schema>;

export const verifyMandateReasonCodeSchema = z.enum(VERIFY_MANDATE_REASON_CODES);

export type { VerifyMandateReasonCode } from "./reason-codes";

export type VerifyMandateResponse = {
  valid: boolean;
  revoked: boolean | null;
  within_budget: boolean | null;
  origin_allowed: boolean | null;
  requires_refundability: boolean | null;
  reason_code: z.infer<typeof verifyMandateReasonCodeSchema>;
  retryable: boolean;
  checked_at: string;
};

export const verifyMandateInputSchema = z
  .object({
    mandate: mandateV1Schema,
    requested_amount_base: z.string().regex(/^[0-9]+$/),
    target_origin: httpsOrigin,
  })
  .strict();