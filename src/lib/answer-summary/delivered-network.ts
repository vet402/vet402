// 最後に届いた購入の網（CAIP-2）を、check の答えの中の値だけから読む。入口: deliveredNetworkOf。
// 条件の記録（verified_terms）が無い網（XRPL など）でも、l1_purchases の同じ秒の行に網がある。行も条件も無ければ null（推測しない）。
import { canonicalNetworkId } from "@/lib/observatory/chains";

export type DeliveredNetworkInput = {
  verified_terms: { network: string; verified_at: string } | null;
  evidence_age?: { last_delivered_at: string | null } | null;
  l1_purchases?: readonly { attempted_at: string | null; network: string | null }[];
};

const second = (iso: string | null | undefined): number => Math.floor(Date.parse(iso ?? "") / 1000);

export function deliveredNetworkOf(c: DeliveredNetworkInput): string | null {
  const at = second(c.evidence_age?.last_delivered_at);
  if (!Number.isFinite(at)) return null;
  const vt = c.verified_terms;
  const network = vt && second(vt.verified_at) === at ? vt.network : c.l1_purchases?.find((p) => p.network && second(p.attempted_at) === at)?.network;
  return network ? canonicalNetworkId(network) : null;
}
