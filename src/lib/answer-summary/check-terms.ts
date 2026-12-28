// ============================================================
// 払う前の答え（無料の check・decision?url= と MCP check_x402_seller）に足す、読み方の欄（2026-12-28）。
// 入口: withReadableTerms、CHECK_HOW_TO_READ。既にある欄の値は変えない。有料の check には足さない。
// ============================================================
import { amountText, ledgerAmountOf } from "./amount";

/** 理由と欄の名前に出る l0・l1・l2 と、refunds.paid_units の数え方。 */
export const CHECK_HOW_TO_READ =
  "l0: the 402, read without paying. l1: a purchase by vet402. l2: its response against the declared output. " +
  "refunds.paid_units: what vet402 paid on Base purchases that failed on the seller's side and whose 30 days for a refund have passed, 0 when there are none.";

type Terms = { network: string; asset: string; amount: string };

/** verified_terms に、通貨の名と小数の額を足した写し。資産が表に無い時は、推測せずそのまま返す。 */
function readable<T extends Terms>(t: T): T & { asset_symbol?: string; amount_decimal?: string } {
  const known = ledgerAmountOf(t.network, t.asset, t.amount);
  return known ? { ...t, asset_symbol: known.symbol, amount_decimal: amountText(known).split(" ")[0]! } : t;
}

/** 元の答えは共有の控えに載るので、書き換えずに写しを返す。記録の無い答えには、読み方の説明を足さない。 */
export function withReadableTerms<T extends { recommendation: string | null; verified_terms: Terms | null }>(
  out: T,
): T & { how_to_read?: string } {
  return {
    ...(out.recommendation === null ? {} : { how_to_read: CHECK_HOW_TO_READ }),
    ...out,
    ...(out.verified_terms ? { verified_terms: readable(out.verified_terms) } : {}),
  };
}
