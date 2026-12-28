// 掲載の額（資産そのものの桁の整数）を USD にする。ドル建てと桁が分かる資産だけで、それ以外は推測せず null。
// JPYC は 18 桁の円建て、Stellar の USDC は 7 桁、Hedera の 0.0.0 は HBAR。XRPL の 402 は小数の額なので読まない（RLUSD は下の表に入れない）。
import { tokenAmountOf } from "@/lib/answer-summary/amount";

const USD_SYMBOLS = new Set(["USDC", "USDC.e", "USD1", "USDG", "OUSD", "USDT", "USDT0"]);

export function listingPriceUsd(amount: string | null, asset: string | null | undefined, network: string | null): number | null {
  if (!asset || !network) return null;
  const a = tokenAmountOf(network, asset, amount);
  return a && USD_SYMBOLS.has(a.symbol) ? Number(a.units) / 10 ** a.decimals : null;
}
