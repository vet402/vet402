import { BNB_LEDGER_SCALE } from "@/lib/observatory/x402-payer";
import { STELLAR_LEDGER_SCALE, STELLAR_PUBNET_CAIP2 } from "@/lib/observatory/stellar402-payer";
import { eurcAssetForNetwork, usdcAssetForNetwork } from "@/lib/observatory/chains";

function normalizeLedgerUnitsTo6DecimalString(units: string, network: string): string | null {
  if (!/^\d{1,30}$/.test(units)) return null;
  let ledger: bigint;
  try {
    ledger = BigInt(units);
  } catch {
    return null;
  }
  if (ledger < 0n) return null;

  if (network.includes("bnb") || network === "eip155:56") {
    if (ledger % BNB_LEDGER_SCALE !== 0n) return null;
    ledger = ledger / BNB_LEDGER_SCALE;
  } else if (network === STELLAR_PUBNET_CAIP2 || network.startsWith("stellar:")) {
    if (ledger % STELLAR_LEDGER_SCALE !== 0n) return null;
    ledger = ledger / STELLAR_LEDGER_SCALE;
  }

  const whole = ledger / 1_000_000n;
  const frac = ledger % 1_000_000n;
  return `${whole.toString()}.${frac.toString().padStart(6, "0")}`;
}

/**
 * 402 / 台帳の amount を 6 桁小数の USD 文字列へ（spec P2-2・TOOLS:151 準拠）。
 * 各チェーンの正規 USDC 資産だけ換算する（為替は入れない）。
 * BNB USD1 は ×10^12。Stellar は ×10。換算不能は null。
 */
export function ledgerUnitsToUsd6(units: string, network: string | null, asset: string | null): string | null {
  if (!network || !asset) return null;
  const usdc = usdcAssetForNetwork(network);
  const assetLower = asset.toLowerCase();
  const isUsdc = (usdc !== null && usdc === assetLower) || assetLower === "usdc";
  if (!isUsdc) return null;
  return normalizeLedgerUnitsTo6DecimalString(units, network);
}

/** EURC 台帳単位を 6 桁小数の EUR 文字列へ（為替なし。price_eur 用）。 */
export function ledgerUnitsToEur6(units: string, network: string | null, asset: string | null): string | null {
  if (!network || !asset) return null;
  const eurc = eurcAssetForNetwork(network);
  const assetLower = asset.toLowerCase();
  const isEurc = (eurc !== null && eurc === assetLower) || assetLower === "eurc";
  if (!isEurc) return null;
  return normalizeLedgerUnitsTo6DecimalString(units, network);
}

export function usd6ToMicro(usd6: string): bigint | null {
  const m = /^(\d+)\.(\d{6})$/.exec(usd6);
  if (!m) return null;
  try {
    return BigInt(m[1]!) * 1_000_000n + BigInt(m[2]!);
  } catch {
    return null;
  }
}

export function microToUsd6(micro: bigint): string {
  const neg = micro < 0n;
  const v = neg ? -micro : micro;
  const whole = v / 1_000_000n;
  const frac = v % 1_000_000n;
  const s = `${whole.toString()}.${frac.toString().padStart(6, "0")}`;
  return neg ? `-${s}` : s;
}