// GET /api/v1/find の network は pay_network の別名（check・decision・diagnose と同じ名前で送る人がいる）。無料の find だけが受ける。
// 入口: withNetworkAlias。別名で送られて pay_asset が無い時は、その網で受ける資産の先頭（多くは USDC）で読み、答えの pay_with がそれを言う。
import { payableAssetsOnNetwork } from "@/lib/find/payable-assets";
import { defaultDollarAsset } from "@/lib/find/call-filter";
import { canonicalNetworkId } from "@/lib/observatory/chains";

export const FIND_NETWORK_CONFLICT = "network and pay_network mean the same here, and the values you sent differ. Send one of them.";

/** 呼び手の引数は書き換えず、写しを返す。2 つの網が違えば conflict。 */
export function withNetworkAlias(sent: URLSearchParams): { params: URLSearchParams } | { conflict: string } {
  const names = sent.getAll("network");
  if (names.length === 0) return { params: sent };
  const all = [...names, ...sent.getAll("pay_network")].map((n) => canonicalNetworkId(n.trim()));
  if (new Set(all).size > 1) return { conflict: FIND_NETWORK_CONFLICT };
  const params = new URLSearchParams(sent);
  params.delete("network");
  if (!sent.has("pay_network")) params.set("pay_network", names[0]!.trim());
  if (!params.has("pay_asset")) {
    // 知らない網でも資産を入れて送る: 断る理由が「資産が無い」でなく「網を知らない」になる。
    params.set("pay_asset", payableAssetsOnNetwork(all[0]!)[0]?.symbol ?? defaultDollarAsset(all[0]));
  }
  return { params };
}
