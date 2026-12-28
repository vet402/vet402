import { eurcAssetForNetwork, usdcAssetForNetwork } from "@/lib/observatory/chains";

function normalizeLedgerUnitsTo6DecimalString(units: string): string | null {
  if (!/^\d{1,30}$/.test(units)) return null;
  let ledger: bigint;
  try {
    ledger = BigInt(units);
  } catch {
    return null;
  }
  if (ledger < 0n) return null;

  const whole = ledger / 1_000_000n;
  const frac = ledger % 1_000_000n;
  return `${whole.toString()}.${frac.toString().padStart(6, "0")}`;
}

/**
 * 台帳の amount_units（どの網でも 6 桁で記帳済み）を 6 桁小数の USD 文字列へ（spec P2-2・TOOLS:151 準拠）。
 * 各チェーンの正規 USDC 資産だけ換算する（為替は入れない）。
 * 換算不能は null。
 */
export function ledgerUnitsToUsd6(units: string, network: string | null, asset: string | null): string | null {
  if (!network || !asset) return null;
  const usdc = usdcAssetForNetwork(network);
  const assetLower = asset.toLowerCase();
  const isUsdc = (usdc !== null && usdc === assetLower) || assetLower === "usdc";
  if (!isUsdc) return null;
  return normalizeLedgerUnitsTo6DecimalString(units);
}

/** EURC 台帳単位を 6 桁小数の EUR 文字列へ（為替なし。price_eur 用）。 */
export function ledgerUnitsToEur6(units: string, network: string | null, asset: string | null): string | null {
  if (!network || !asset) return null;
  const eurc = eurcAssetForNetwork(network);
  const assetLower = asset.toLowerCase();
  const isEurc = (eurc !== null && eurc === assetLower) || assetLower === "eurc";
  if (!isEurc) return null;
  return normalizeLedgerUnitsTo6DecimalString(units);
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