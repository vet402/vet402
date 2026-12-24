import { jcsSerialize } from "@/lib/signing/jcs";
import { getResponseSigningKid, signBytesWithResponseKey } from "@/lib/signing/response-signature";

export type TrustScoreViewUnsigned = {
  type: "vet402_trust.v1";
  origin: string;
  payTo: string | null;
  chain: string;
  verdict: "ALLOW" | "WARN" | "BLOCK" | "UNKNOWN";
  score: number | null;
  evidence: {
    settled: number;
    delivered: number;
    notDelivered: number;
    resultUnseen: number;
    inconclusive4xx: number;
  };
  asOf: string;
  ttlSeconds: number;
  keyId: string;
  signature: string;
};

/** Signs the JCS of the body without `signature` (bridge contract). keyId is part of the signed body. */
export function signTrustScoreView(
  body: Omit<TrustScoreViewUnsigned, "keyId" | "signature">,
): TrustScoreViewUnsigned | null {
  const keyId = getResponseSigningKid();
  if (!keyId) return null;
  const unsigned = { ...body, keyId };
  const signed = signBytesWithResponseKey(Buffer.from(jcsSerialize(unsigned), "utf8"));
  if (!signed || signed.kid !== keyId) return null;
  return {
    ...unsigned,
    signature: `0x${Buffer.from(signed.sig, "base64url").toString("hex")}`,
  };
}
