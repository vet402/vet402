import { jcsSerialize } from "@/lib/signing/jcs";
import { isoUtcSeconds, signBytesWithResponseKey } from "@/lib/signing/response-signature";
import { PRICE_REFERENCE_SIGNATURE_TTL_SECONDS } from "@/lib/price-reference/config";
import type { PriceReferenceV1, SignatureEnvelope } from "@/lib/price-reference/types";

export function signPriceReference(
  unsigned: Omit<PriceReferenceV1, "signature_envelope">,
  now = new Date(),
): PriceReferenceV1 | null {
  const issued = isoUtcSeconds(now);
  const expires = isoUtcSeconds(new Date(now.getTime() + PRICE_REFERENCE_SIGNATURE_TTL_SECONDS * 1000));
  const kidPeek = signBytesWithResponseKey(Buffer.from(jcsSerialize({ v: 1 }), "utf8"));
  if (!kidPeek) return null;
  const payload: Omit<PriceReferenceV1, "signature_envelope"> & {
    signature_envelope: Omit<SignatureEnvelope, "signature">;
  } = {
    ...unsigned,
    signature_envelope: {
      algorithm: "Ed25519",
      canonicalization: "RFC8785-JCS",
      key_id: kidPeek.kid,
      issued_at: issued,
      expires_at: expires,
    },
  };
  const signedMeta = signBytesWithResponseKey(Buffer.from(jcsSerialize(payload), "utf8"));
  if (!signedMeta) return null;
  const signature_envelope: SignatureEnvelope = {
    algorithm: "Ed25519",
    canonicalization: "RFC8785-JCS",
    key_id: signedMeta.kid,
    issued_at: issued,
    expires_at: expires,
    signature: `0x${Buffer.from(signedMeta.sig, "base64url").toString("hex")}`,
  };
  return { ...unsigned, signature_envelope };
}