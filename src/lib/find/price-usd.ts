// 掲載の額（資産そのものの桁の整数）を USD にする。ドル建てと桁が分かる資産だけで、それ以外は推測せず null。
// JPYC は 18 桁の円建て、Stellar の USDC は 7 桁、Hedera の 0.0.0 は HBAR。XRPL の 402 は小数の額なので読まない（RLUSD は下の表に入れない）。
import { tokenAmountOf } from "@/lib/answer-summary/amount";
import type { PayWith, PayWithRecord } from "@/lib/find/pay-with";

const USD_SYMBOLS = new Set(["USDC", "USDC.e", "USD1", "USDG", "OUSD", "USDT", "USDT0"]);

export function listingPriceUsd(amount: string | null, asset: string | null | undefined, network: string | null): number | null {
  if (!asset || !network) return null;
  const a = tokenAmountOf(network, asset, amount);
  return a && USD_SYMBOLS.has(a.symbol) ? Number(a.units) / 10 ** a.decimals : null;
}

/** ドル建てと分かる資産の桁。分からなければ null。 */
export function dollarDecimals(network: string, asset: string): number | null {
  const a = tokenAmountOf(network, asset, "0");
  return a && USD_SYMBOLS.has(a.symbol) ? a.decimals : null;
}

/** 名指しの網で、その売り手が求める額。網の綴りは目録ごとに違うので、呼び手の網で引く。 */
export const payWithPriceUsd = (rec: Pick<PayWithRecord, "accept">, pw: Pick<PayWith, "network">): number | null => listingPriceUsd(rec.accept.amount, rec.accept.asset, pw.network);
export const PAY_WITH_PRICE_NOTE = "price_usd on each row is the price on this network. network on a row is the first one in the seller's listing.";
