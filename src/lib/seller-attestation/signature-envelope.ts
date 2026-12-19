import { randomBytes } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import { isoUtcSeconds, signBytesWithResponseKey } from "@/lib/signing/response-signature";

export type SignatureEnvelope = {
  algorithm: "Ed25519";
  canonicalization: "RFC8785-JCS";
  key_id: string;
  issued_at: string;
  expires_at: string;
  signature: string;
};

export function newAttestationId(): string {
  return `att_${randomBytes(12).toString("base64url").replace(/[^a-zA-Z0-9]/g, "x")}`;
}

export function attachSignatureEnvelope<T extends Record<string, unknown>>(
  body: T,
  opts: { issuedAt: Date; expiresAt: Date },
): (T & { signature_envelope: SignatureEnvelope }) | null {
  const issued_at = isoUtcSeconds(opts.issuedAt);
  const expires_at = isoUtcSeconds(opts.expiresAt);
  const kidProbe = signBytesWithResponseKey(Buffer.from("vet402-attestation-probe", "utf8"));
  if (!kidProbe) return null;
  const envelopeWithoutSig = {
    algorithm: "Ed25519" as const,
    canonicalization: "RFC8785-JCS" as const,
    key_id: kidProbe.kid,
    issued_at,
    expires_at,
  };
  const payload = { ...body, signature_envelope: envelopeWithoutSig };
  const bytes = Buffer.from(jcsSerialize(payload), "utf8");
  const sig = signBytesWithResponseKey(bytes);
  if (!sig) return null;
  return {
    ...body,
    signature_envelope: {
      ...envelopeWithoutSig,
      key_id: sig.kid,
      signature: `0x${Buffer.from(sig.sig, "base64url").toString("hex")}`,
    },
  };
}