import { jcsSerialize } from "@/lib/signing/jcs";
import { signBytesWithResponseKey } from "@/lib/signing/response-signature";

export type SignatureEnvelope = {
  algorithm: "Ed25519";
  canonicalization: "RFC8785-JCS";
  key_id: string;
  issued_at: string;
  expires_at: string;
  signature: string;
};

export function signAgentTrustProfile<T extends Record<string, unknown>>(
  body: T,
  ttlSeconds = 600,
): (T & { signature_envelope: SignatureEnvelope }) | null {
  const now = Date.now();
  const issued_at = new Date(now).toISOString();
  const expires_at = new Date(now + ttlSeconds * 1000).toISOString();
  const probe = signBytesWithResponseKey(Buffer.from("vet402-agent-trust-profile.v1", "utf8"));
  if (!probe) return null;
  const envelopePartial = {
    algorithm: "Ed25519" as const,
    canonicalization: "RFC8785-JCS" as const,
    key_id: probe.kid,
    issued_at,
    expires_at,
  };
  const canonical = jcsSerialize({ ...body, signature_envelope: envelopePartial });
  const sigPass = signBytesWithResponseKey(Buffer.from(canonical, "utf8"));
  if (!sigPass) return null;
  return {
    ...body,
    signature_envelope: {
      ...envelopePartial,
      key_id: sigPass.kid,
      signature: `0x${Buffer.from(sigPass.sig, "base64url").toString("hex")}`,
    },
  };
}