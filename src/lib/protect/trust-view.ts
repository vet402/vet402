import { canonicalUrl } from "@/lib/ids/canonical";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { checkSeller, type CheckSellerDeps } from "@/lib/mcp/tools";
import { BRIDGE } from "@/lib/protect/bridge-constants";
import { signTrustScoreView, type TrustScoreViewUnsigned } from "@/lib/protect/trust-sign";

export function originToCheckUrl(origin: string): string | null {
  const trimmed = origin.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    const c = canonicalUrl(trimmed);
    return c?.url ?? null;
  }
  const c = canonicalUrl(`https://${trimmed}/`);
  return c?.url ?? null;
}

export type TrustQuery = { origin: string; payTo?: string | null; chain?: string };

export async function buildSignedTrustScoreView(
  query: TrustQuery,
  deps: CheckSellerDeps,
): Promise<TrustScoreViewUnsigned | null> {
  const url = originToCheckUrl(query.origin);
  if (!url) return null;
  const chain = query.chain?.trim() || "eip155:8453";
  const now = new Date();
  let seller;
  try {
    seller = await checkSeller(deps, { url, method: "GET", network: chain });
  } catch {
    return null;
  }
  const asOf = now.toISOString();
  const ttlSeconds = Math.min(BRIDGE.trustTtlMaxSeconds, 600);
  const payTo = query.payTo?.trim().toLowerCase() ?? null;

  if (seller.not_in_catalog) {
    const unsigned: Omit<TrustScoreViewUnsigned, "keyId" | "signature"> = {
      type: "vet402_trust.v1",
      origin: query.origin.trim(),
      payTo: payTo && /^0x[0-9a-f]{40}$/.test(payTo) ? payTo : null,
      chain,
      verdict: "UNKNOWN",
      score: null,
      evidence: { settled: 0, delivered: 0, notDelivered: 0, resultUnseen: 0, inconclusive4xx: 0 },
      asOf,
      ttlSeconds,
    };
    return signTrustScoreView(unsigned);
  }

  const delivery = seller.delivery;
  const attempts = delivery?.paid_attempts ?? 0;
  const delivered = delivery?.delivered ?? 0;
  const settledNotDelivered = delivery?.settled_not_delivered ?? 0;
  const resultUnseen = delivery?.result_unseen ?? 0;
  const recommendation = seller.recommendation ?? "WARN";
  const verdict =
    recommendation === "ALLOW" || recommendation === "WARN" || recommendation === "BLOCK"
      ? recommendation
      : "UNKNOWN";

  const judged = findJudgedAttempts({ paidAttempts30d: attempts, resultUnseen30d: resultUnseen });
  const score =
    judged > 0 && verdict !== "UNKNOWN" ? Math.max(0, Math.min(100, Math.round(wilsonLower(delivered, judged) * 100))) : null;

  const unsigned: Omit<TrustScoreViewUnsigned, "keyId" | "signature"> = {
    type: "vet402_trust.v1",
    origin: query.origin.trim(),
    payTo: payTo && /^0x[0-9a-f]{40}$/.test(payTo) ? payTo : seller.verified_terms?.pay_to?.toLowerCase() ?? null,
    chain,
    verdict,
    score,
    evidence: {
      settled: attempts,
      delivered,
      notDelivered: settledNotDelivered,
      resultUnseen,
      inconclusive4xx: Math.max(0, attempts - delivered - settledNotDelivered - resultUnseen),
    },
    asOf,
    ttlSeconds,
  };
  return signTrustScoreView(unsigned);
}