// 値段・網・資産の引数を断る時の文（2026-12-30）。勧める組は、必ずこの口が受ける組だけにする。
// 入口: payFilterMessage。網の名は表から引き、この文に書き写さない（tests/find-max-usd-networks-1230.test.ts が全部の網で確かめる）。
import { dollarAssetsOn } from "@/lib/answer-summary/amount";
import { defaultDollarAsset, maxUsdToMicros, type CallFilterReason } from "@/lib/find/call-filter";
import { payableAssetsOnNetwork, parsePayWith } from "@/lib/find/pay-with";
import { canonicalNetworkId, isKnownNetworkFilterInput, publicChainCanonRows, publicChainLabel } from "@/lib/observatory/chains";

/** max_usd が使える公開の網の名。 */
export function maxUsdChains(): string[] {
  return publicChainCanonRows().filter((r) => r.network && dollarAssetsOn(r.network).length > 0).map((r) => r.label);
}
const listOf = (names: readonly string[]): string => `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

type Sent = { reason: CallFilterReason; pay_network?: string | null; max_usd?: string | null };

/** 送られた網でそのまま通る次の要求。網が分からない時は Base の例。 */
export function payFilterMessage({ reason, pay_network, max_usd }: Sent): string {
  const sentNet = (pay_network ?? "").trim();
  const known = isKnownNetworkFilterInput(sentNet) || parsePayWith(sentNet, "USDC").ok;
  const network = known ? canonicalNetworkId(sentNet) : "eip155:8453";
  const name = publicChainLabel(network);
  const cap = max_usd && maxUsdToMicros(max_usd) !== null ? max_usd : "0.01";
  const dollars = dollarAssetsOn(network);
  const asset = payableAssetsOnNetwork(network)[0]?.symbol ?? (dollars.length > 0 ? defaultDollarAsset(network) : null);
  const capped = `max_usd=${cap}&pay_network=${network}`;
  const chains = `max_usd works on ${listOf(maxUsdChains())}.`;
  const noCap = asset === null ? `vet402 has no dollar asset on its list for ${name}. Leave pay_network, pay_asset and max_usd out.` : `Send pay_network=${network}&pay_asset=${asset} without max_usd, and read pay_with.accept.amount in each row.`;
  switch (reason) {
    case "unknown_pay_network":
      return `vet402 does not know that pay_network. Send a CAIP-2 id or a slug, for example pay_network=${network}&pay_asset=${asset ?? "USDC"}. ${chains}`;
    case "unknown_asset_symbol":
    case "invalid_pay_asset":
      return `vet402 cannot read that pay_asset on ${name}. ${asset === null ? noCap : `Send pay_network=${network}&pay_asset=${asset}, or the asset id on that chain.`}`;
    case "missing_pay_asset":
      return asset === null ? noCap : `Send both: pay_network=${network}&pay_asset=${asset}.`;
    case "max_usd_needs_usdc":
      return dollars.length === 0
        ? `max_usd cannot read prices on ${name}. ${noCap} ${chains}`
        : `max_usd is in dollars, and vet402 cannot read that pay_asset as dollars. On ${name}, send ${capped} and leave pay_asset out. It is then ${dollars[0]!.symbol}.`;
    case "invalid_max_usd":
      return `max_usd is a decimal above 0 with at most 6 digits on each side of the point. ${dollars.length > 0 ? `Send ${capped}.` : `${noCap} ${chains}`}`;
    case "invalid_call":
    case "missing_max_usd":
      return `call takes one value, plain_get, and goes with max_usd, pay_network and pay_asset. For a price cap alone, leave call out and send ${dollars.length > 0 ? capped : `max_usd=${cap}&pay_network=eip155:8453`}.`;
    default:
      return `To cap the price on one chain, send max_usd=${cap}&pay_network=${network}. pay_asset is then ${dollars[0]?.symbol ?? "USDC"}. ${chains}`;
  }
}
