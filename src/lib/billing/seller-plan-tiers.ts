// ============================================================
// 売り手枠の3段。受取（atomic USDC・6桁）から段を決める。
// 入口: sellerPlanTierForReceipt。呼び手: seller-plan-core と売り手頁の提示。
// 注意: 環境変数にしない。Pro の 49000000 はここには置かない。
// ============================================================

export const SELLER_PLAN_TIER_29 = { tier: "29", amountAtomic: "29000000", usd: "29" } as const;
export const SELLER_PLAN_TIER_99 = { tier: "99", amountAtomic: "99000000", usd: "99" } as const;
export const SELLER_PLAN_TIER_299 = { tier: "299", amountAtomic: "299000000", usd: "299" } as const;

export const SELLER_PLAN_TIERS = [SELLER_PLAN_TIER_29, SELLER_PLAN_TIER_99, SELLER_PLAN_TIER_299] as const;

/** 正典 SQL と同じ資産文字列（大文字小文字を区別する）。 */
export const SELLER_PLAN_RECEIPT_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const SELLER_PLAN_RECEIPT_CHAIN = "eip155:8453";
export const SELLER_PLAN_ZERO_PAYEE = "0x0000000000000000000000000000000000000000";

const RECEIPT_500 = 500_000_000n;
const RECEIPT_5000 = 5_000_000_000n;

export type SellerPlanTierName = (typeof SELLER_PLAN_TIERS)[number]["tier"];
export type SellerPlanTier = (typeof SELLER_PLAN_TIERS)[number];

/** 整数の atomic。末尾の .0 だけは許す。小数が残る受取は段にしない。 */
export function normalizeReceiptAtomic(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return trimmed.replace(/^0+(?=\d)/, "");
  const whole = trimmed.match(/^(\d+)\.0+$/);
  if (whole) return whole[1].replace(/^0+(?=\d)/, "");
  throw new Error("receipt_not_atomic");
}

export function sellerPlanTierForReceipt(receivedAtomic: string): SellerPlanTier {
  const n = BigInt(normalizeReceiptAtomic(receivedAtomic));
  if (n >= RECEIPT_5000) return SELLER_PLAN_TIER_299;
  if (n >= RECEIPT_500) return SELLER_PLAN_TIER_99;
  return SELLER_PLAN_TIER_29;
}

/** 6桁のまま USD にする（499990000 → 499.990000）。 */
export function sellerPlanUsdFromAtomic(atomic: string): string {
  const n = BigInt(normalizeReceiptAtomic(atomic));
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0");
  return `${whole}.${frac}`;
}

export function isSellerPlanPrice(amount: string): boolean {
  return SELLER_PLAN_TIERS.some((tier) => tier.amountAtomic === amount);
}
