import { BNB_LEDGER_SCALE } from "@/lib/observatory/x402-payer";
import { STELLAR_LEDGER_SCALE, STELLAR_PUBNET_CAIP2 } from "@/lib/observatory/stellar402-payer";
import { eurcAssetForNetwork, usdcAssetForNetwork } from "@/lib/observatory/chains";

/**
 * 402 / 台帳の amount を 6 桁小数の USD 文字列へ（spec P2-2・TOOLS:151 準拠）。
 * USDC / EURC 系は 6 桁除算（EURC は euro 建ての額をそのまま USD 原子単位として集計）。
 * BNB USD1 は ×10^12。Stellar は ×10。換算不能は null。
 */
export function ledgerUnitsToUsd6(units: string, network: string | null, asset: string | null): string | null {
  if (!/^\d{1,30}$/.test(units) || !network || !asset) return null;
  const usdc = usdcAssetForNetwork(network);
  const eurc = eurcAssetForNetwork(network);
  const assetLower = asset.toLowerCase();
  const isUsdc =
    (usdc && usdc === assetLower) ||
    assetLower === "usdc" ||
    assetLower.endsWith("usdc");
  const isEurc =
    (eurc && eurc === assetLower) ||
    assetLower === "eurc" ||
    assetLower.endsWith("eurc");
  if (!isUsdc && !isEurc) return null;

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