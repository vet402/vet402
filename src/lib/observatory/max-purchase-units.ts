// ============================================================
// 1 回の買いの上限（USDC 6 桁の base units）。x402-payer から値も式も変えずに移しただけ（2026-12-16）。
// 入口: MAX_PER_PURCHASE_UNITS。呼び手: x402-payer（再輸出）と、売り手枠の頁の「買えるか」の読み取り。
// 注意: このファイルは何も import しない。/sellers の頁が支払いのモジュールを読まずに同じ上限を使うため。
// ============================================================

/**
 * Hard per-purchase ceiling in USDC base units (6 decimals): $1.00.
 * Catalog average is $0.32 (2026-08-13 survey); anything above the ceiling
 * is out of the observatory's price band and is recorded as such, not paid.
 * Env-tunable for W later, never above the daily budget.
 */
export const MAX_PER_PURCHASE_UNITS = (() => {
  const raw = process.env.OBSERVATORY_L1_MAX_PURCHASE_UNITS;
  if (!raw) return 1_000_000n;
  try {
    const v = BigInt(raw);
    return v > 0n && v <= 25_000_000n ? v : 1_000_000n;
  } catch {
    return 1_000_000n;
  }
})();
