// 原子単位の額を「0.003 USDC」の形にする。桁と記号は既にある表から引き、表に無い資産は推測せず null。
// 入口: TokenAmount、offerAmountOf（402 の額）、tokenAmountOf（チェーンで読んだ額）、ledgerAmountOf（台帳の額）、amountText。
// 402 の額と台帳の額を比べる時は、offerAmountOf と ledgerAmountOf を amountVsLastPrice に渡す。数字のまま比べない。
import { BNB_CAIP2, BNB_USD1_ADDRESS, BNB_USD1_DECIMALS } from "@/lib/chain/bnb";
import { pinnedAssetFor, RLUSD_ISSUER } from "@/lib/diagnose/assets";
import { payableAssetsOnNetwork } from "@/lib/find/payable-assets";
import { canonicalNetworkId } from "@/lib/observatory/chains";

export type TokenAmount = { units: bigint; decimals: number; symbol: string };

/** 購入の台帳（x402_l1_purchases.amount_units）は、どの網でも 6 桁。 */
const LEDGER_DECIMALS = 6;
const DIGITS = /^\d{1,78}$/;

/**
 * chains.ts と diagnose の表に無いドル建ての資産。2026-12-28 に、契約の decimals と symbol を公開の RPC で読み、
 * 発行元か網の公式の一覧に同じアドレスがある物だけを足した。どれも 6 桁。名乗りだけの物は足さない。
 */
const USD_6_BY_NETWORK: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // docs.robinhood.com/chain/contracts・docs.paxos.com。vet402 の購入 21 件とも、台帳の額が 402 の額と同じ。
  "eip155:4663": { "0x5fc5360d0400a0fd4f2af552add042d716f1d168": "USDG" },
  // tokenlist.tempo.xyz。契約の currency() は USD。
  "eip155:4217": { "0x20c0000000000000000000006a37da5c996874be": "OUSD" },
  // developers.circle.com/stablecoins/usdc-contract-addresses（Injective・Monad）。
  "eip155:1776": { "0xa00c59ff5a080d2b954d0c75e46e22a0c371235a": "USDC" },
  "eip155:143": { "0x754704bc059f8c67012fed69bc8a327a5aafb603": "USDC" },
  // docs.usdt0.to（X Layer）。
  "eip155:196": { "0x779ded0c9e1022225f8e0630b35a9b54be713736": "USDT0" },
  // tether.to/en/supported-protocols。
  "eip155:42220": { "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e": "USDT" },
};

const TEMPO_USDC_E = "0x20C000000000000000000000b9537d11c60E8b50";

function same(network: string, a: string, b: string): boolean {
  return network.startsWith("eip155:") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function assetOf(networkRaw: string, asset: string): { symbol: string; decimals: number } | null {
  const network = canonicalNetworkId(networkRaw);
  if (network === BNB_CAIP2 && same(network, asset, BNB_USD1_ADDRESS)) return { symbol: "USD1", decimals: BNB_USD1_DECIMALS };
  if (network === "xrpl:0") {
    if (asset === "XRP") return { symbol: "XRP", decimals: 6 };
    if (asset === `RLUSD:${RLUSD_ISSUER}`) return { symbol: "RLUSD", decimals: 6 };
    // 発行者の無い RLUSD は、同じ名前の別の資産と区別できない。
    return null;
  }
  const usd6 = USD_6_BY_NETWORK[network]?.[asset.toLowerCase()];
  if (usd6) return { symbol: usd6, decimals: 6 };
  const pin = pinnedAssetFor(network, asset);
  if (pin?.kind === "jpyc") return { symbol: "JPYC", decimals: pin.decimals };
  if (pin && network === "eip155:4217") return { symbol: "USDC.e", decimals: pin.decimals };
  const hit = payableAssetsOnNetwork(network).find((a) => a.ids.some((id) => same(network, id, asset)));
  // 表の USDC と EURC はどの網でも 6 桁で、違う網（Stellar の 7 桁）は pin が桁を持つ。
  return hit ? { symbol: hit.symbol, decimals: pin?.decimals ?? 6 } : null;
}

/** その網で vet402 が桁まで知っているドル建ての資産。先頭が、資産を言わずに上限だけ送られた時の既定。XRPL は 402 の額が小数なので無い。 */
export function dollarAssetsOn(networkRaw: string): { id: string; symbol: string }[] {
  const network = canonicalNetworkId(networkRaw);
  if (network === "xrpl:0") return [];
  const ids = [
    ...payableAssetsOnNetwork(network).flatMap((a) => (a.symbol === "USDC" ? [a.ids[0]!] : [])),
    ...Object.keys(USD_6_BY_NETWORK[network] ?? {}),
    ...(network === "eip155:4217" ? [TEMPO_USDC_E] : []),
    ...(network === BNB_CAIP2 ? [BNB_USD1_ADDRESS] : []),
  ];
  // Tempo は、vet402 が払っている USDC.e を先に。
  const known = ids.flatMap((id) => {
    const a = assetOf(network, id);
    return a ? [{ id, symbol: a.symbol }] : [];
  });
  return known.sort((a, b) => Number(b.symbol.startsWith("USDC")) - Number(a.symbol.startsWith("USDC")));
}

/** 整数の最小単位の額（資産そのものの桁）。402 の額は offerAmountOf で読む。 */
export function tokenAmountOf(network: string, asset: string | null, units: string | null): TokenAmount | null {
  if (!asset || !units || !DIGITS.test(units)) return null;
  const known = assetOf(network, asset);
  return known ? { units: BigInt(units), ...known } : null;
}

/** 402 の額を、この記録の額と比べられない網（XRPL は小数の綴り、Hedera は HBAR）。 */
export const amountUnreadable = (network: string | null | undefined): boolean => !!network && /^(?:xrpl|hedera):/.test(canonicalNetworkId(network));

/**
 * 402 に書かれた額。XRPL と Hedera は null（台帳と比べられない）:
 * XRPL の RLUSD は 402 が小数の額で書くので、「1」は最小単位の 1 でなく 1 RLUSD。Hedera の台帳は、払った HBAR を USD に直した額。
 */
export function offerAmountOf(network: string, asset: string | null, amount: string | null): TokenAmount | null {
  const net = canonicalNetworkId(network);
  if (net.startsWith("xrpl:") || net.startsWith("hedera:") || !asset || !amount || !/^\d+$/.test(amount)) return null;
  // 桁数の上限は置かない。とても大きい額も「高い」と言う（本文の大きさは呼び手が切る）。
  const known = assetOf(net, asset);
  return known ? { units: BigInt(amount), ...known } : null;
}

/** 購入の台帳の額（6 桁）。記号は資産から引く。 */
export function ledgerAmountOf(network: string, asset: string | null, units: string | null): TokenAmount | null {
  const known = tokenAmountOf(network, asset, units);
  return known ? { ...known, decimals: LEDGER_DECIMALS } : null;
}

/** 3000・6 桁・USDC → "0.003 USDC"。丸めない。 */
export function amountText(a: TokenAmount): string {
  const s = a.units.toString().padStart(a.decimals + 1, "0");
  const frac = s.slice(s.length - a.decimals).replace(/0+$/, "");
  return `${s.slice(0, s.length - a.decimals)}${frac ? `.${frac}` : ""} ${a.symbol}`;
}
