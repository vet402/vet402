const WHOLE = /^(?:0|[1-9]\d*)$/;
const FRAC = /^\d{1,6}$/;

const MIN_UNITS = 500_000n;
const MAX_UNITS = 2_000_000n;

/** USDC base units (6 decimals) for Protect shop route prices ($0.50–$2.00). */
export function parseProtectShopPriceUsd(raw: string): bigint {
  const s = raw.trim();
  if (!s) throw new Error("priceUsd invalid");
  const dot = s.indexOf(".");
  const whole = dot === -1 ? s : s.slice(0, dot);
  const frac = dot === -1 ? "" : s.slice(dot + 1);
  if (!WHOLE.test(whole) || (frac && !FRAC.test(frac))) throw new Error("priceUsd invalid");
  const frac6 = (frac + "000000").slice(0, 6);
  const units = BigInt(whole) * 1_000_000n + BigInt(frac6 || "0");
  if (units < MIN_UNITS || units > MAX_UNITS) throw new Error("priceUsd out of range");
  return units;
}

export function formatProtectShopPriceUsd(units: bigint): string {
  const digits = units.toString().padStart(7, "0");
  const whole = digits.slice(0, -6).replace(/^0+/, "") || "0";
  const frac = digits.slice(-6).replace(/0+$/, "");
  if (!frac) return whole;
  return `${whole}.${frac}`;
}

export const PROTECT_SHOP_PRICE_RANGE_MSG = "Price per call must be from $0.50 to $2.00.";