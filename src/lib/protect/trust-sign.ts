import { jcsSerialize } from "@/lib/signing/jcs";
import { signBytesWithResponseKey } from "@/lib/signing/response-signature";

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

export function signTrustScoreView(
  body: Omit<TrustScoreViewUnsigned, "keyId" | "signature">,
): TrustScoreViewUnsigned | null {
  const { signature: _s, keyId: _k, ...unsigned } = body as TrustScoreViewUnsigned;
  const text = jcsSerialize(unsigned);
  const signed = signBytesWithResponseKey(Buffer.from(text, "utf8"));
  if (!signed) return null;
  return {
    ...body,
    keyId: signed.kid,
    signature: `0x${Buffer.from(signed.sig, "base64url").toString("hex")}`,
  };
}