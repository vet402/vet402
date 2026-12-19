import { jcsSerialize } from "@/lib/signing/jcs";
import { isoUtcSeconds, signBytesWithResponseKey } from "@/lib/signing/response-signature";
import type { SignatureEnvelope } from "@/lib/seller-attestation/signature-envelope";

export type RevokedAttestationsDocument = {
  type: "vet402_revoked_attestations.v1";
  revoked_attestation_ids: string[];
  signature_envelope: SignatureEnvelope;
};

function parseRevokedIds(env: NodeJS.ProcessEnv): string[] {
  const raw = env.VET402_REVOKED_ATTESTATION_IDS?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^att_[a-zA-Z0-9]{16,48}$/.test(s));
}

export function buildRevokedAttestationsDocument(
  env: NodeJS.ProcessEnv = process.env,
): RevokedAttestationsDocument | null {
  const revoked_attestation_ids = [...new Set(parseRevokedIds(env))].sort();
  const issuedAt = new Date();
  const kidProbe = signBytesWithResponseKey(Buffer.from("vet402-revocation-probe", "utf8"));
  if (!kidProbe) return null;
  const envelopeWithoutSig = {
    algorithm: "Ed25519" as const,
    canonicalization: "RFC8785-JCS" as const,
    key_id: kidProbe.kid,
    issued_at: isoUtcSeconds(issuedAt),
    expires_at: isoUtcSeconds(new Date(issuedAt.getTime() + 24 * 60 * 60 * 1000)),
  };
  const body = {
    type: "vet402_revoked_attestations.v1" as const,
    revoked_attestation_ids,
    signature_envelope: envelopeWithoutSig,
  };
  const bytes = Buffer.from(jcsSerialize(body), "utf8");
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