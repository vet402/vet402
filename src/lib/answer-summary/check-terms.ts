// ============================================================
// 払う前の答え（無料の check・decision?url= と MCP check_x402_seller）に足す、読み方の欄（2026-12-28）。
// 入口: withReadableTerms、CHECK_HOW_TO_READ。既にある欄の値は変えない。有料の check には足さない。
// ============================================================
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { amountText, ledgerAmountOf } from "./amount";

/** 理由と欄の名前に出る l0・l1・l2 と、settled・delivered、空の一覧の読み方。 */
export const CHECK_HOW_TO_READ =
  "l0: the 402, read without paying. l1: a purchase by vet402. l2: its response against the declared output. " +
  "settled: the money moved. delivered: content also came back. A 202 counts in result_unseen. " +
  "Empty pay_to_flags: no match on the sanctions lists vet402 reads. Empty same_host_listings: looked up when a URL has no listing. " +
  "as_of: when vet402 judged the record, which can be minutes before this call. " +
  "Letter case counts in a Solana address and not in a 0x address.";

/** 返金を 1 つも待っていない答え（0）には足さない。 */
export const PAID_UNITS_TEXT =
  " refunds.paid_units: what vet402 paid on Base purchases that failed on the seller's side and whose 30 days for a refund have passed.";

/** 署名の付いた答えだけ。 */
export const RECEIPT_TEXT = " POST receipt to /api/v1/receipts/verify to check its signature.";

type Terms = { network: string; asset: string; amount: string };

/** verified_terms に、通貨の名と小数の額を足した写し。資産が表に無い時は、推測せずそのまま返す。 */
function readable<T extends Terms>(t: T): T & { asset_symbol?: string; amount_decimal?: string } {
  const known = ledgerAmountOf(t.network, t.asset, t.amount);
  return known ? { ...t, asset_symbol: known.symbol, amount_decimal: amountText(known).split(" ")[0]! } : t;
}

/** 網の名を足した写し（eip155:5042 → Arc）。名を引けない網はそのまま返す。 */
function named<T extends { network: string }>(row: T): T & { network_name?: string } {
  const name = publicChainLabel(row.network);
  return name === row.network ? row : { ...row, network_name: name };
}

type Refunds = { networks_read: readonly string[]; failures_counted: number; paid_units: string };

/**
 * 返金の数は networks_read の網だけを数える。売り手の網を読んでいない時の 0 は「失敗が無い」ではないので、数を出さず理由を 1 語で言う。
 * 同じホストの、読んでいる網での失敗が 1 つでもあれば、その数は残す。網が分からない答えはそのまま。
 */
function refundsRead(refunds: Refunds | null | undefined, network: string | null | undefined): { refunds?: null; refunds_not_read?: "network" } {
  if (!refunds || !network || refunds.failures_counted > 0) return {};
  const read = refunds.networks_read.map(canonicalNetworkId);
  return read.includes(canonicalNetworkId(network)) ? {} : { refunds: null, refunds_not_read: "network" };
}

/** 送られた URL のクエリが、答えた掲載の URL に無い時だけ言う。 */
export const QUERY_NOT_JUDGED = "The query you sent is not part of canonical_url. The verdict is about that listing, whatever the query.";

function queryNote(asked: string | undefined, listed: string | null | undefined): { note?: string } {
  if (!asked || !listed || !URL.canParse(asked) || !URL.canParse(listed)) return {};
  const { search } = new URL(asked);
  return search !== "" && new URL(listed).search !== search ? { note: QUERY_NOT_JUDGED } : {};
}

/** 元の答えは共有の控えに載るので、書き換えずに写しを返す。asked は聞かれた URL。記録の無い答えには、読み方の説明を足さない。 */
export function withReadableTerms<T extends { recommendation: string | null; canonical_url?: string | null; note?: string | null; verified_terms: Terms | null; listed_terms?: { network: string } | null; refunds?: Refunds | null; l1_purchases?: { network: string | null }[]; verified_pay_to_by_network?: { network: string }[] }>(
  out: T,
  asked?: string,
): T & { how_to_read?: string; refunds_not_read?: "network" } {
  return {
    ...(out.recommendation === null ? {} : { how_to_read: CHECK_HOW_TO_READ + (/[1-9]/.test(out.refunds?.paid_units ?? "") ? PAID_UNITS_TEXT : "") + ("receipt" in out ? RECEIPT_TEXT : "") }),
    ...out,
    ...(out.recommendation !== null && !out.note ? queryNote(asked, out.canonical_url) : {}),
    ...refundsRead(out.refunds, out.verified_terms?.network ?? out.l1_purchases?.[0]?.network ?? out.listed_terms?.network),
    ...(out.verified_terms ? { verified_terms: readable(out.verified_terms) } : {}),
    ...(out.verified_pay_to_by_network ? { verified_pay_to_by_network: out.verified_pay_to_by_network.map(named) } : {}),
  };
}
