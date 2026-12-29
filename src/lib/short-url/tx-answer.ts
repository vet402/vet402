// ============================================================
// https://vet402.com/tx/<網>/<取引> の文字の答え（2026-12-28）。POST /api/v1/after-pay の本文を短い文字に直すだけの純関数。
// 1 行目は「お金が動いた／動いていない／分からない」、すぐ続けて「払い直さない」か「自分の取引の番号を探す」。after-pay の決まりと同じで、「もう 1 度払ってよい」とは一度も言わない。
// 買った URL は聞いていないので、合った・違うは after-pay の文（掲載から引いたと書いてある）をそのまま使う。
// ============================================================
import type { AfterPayResult } from "@/lib/after-pay/check";
import { AFTER_PAY_UNREAD_SUMMARY } from "@/lib/after-pay/summary";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { TEMPO_CHAIN_ID } from "@/lib/observatory/mpp-payer";
import { EVM_PAY_CHAINS } from "@/lib/observatory/x402-payer";
import { agoText } from "@/lib/answer-summary/summary";
import { SITE_URL } from "@/lib/site-url";
import { isWellFormedSettlementTx } from "@/lib/validation/settlement-tx";
import { shownSellerUrl } from "./seller-url";

const ADDRESS_RE = /^[A-Za-z0-9:._-]{1,128}$/;
const AFTER_PAY_URL = `${SITE_URL}/api/v1/after-pay`;

const MOVED = { yes: "MONEY MOVED.", no: "NO MONEY MOVED IN THIS TRANSACTION.", unknown: "NOT KNOWN WHETHER MONEY MOVED.", not_checked: "NOT KNOWN WHETHER MONEY MOVED." } as const;
const lead = (d: string) =>
  d === "find_your_hash" ? "DO NOT PAY AGAIN YET. FIND YOUR OWN TRANSACTION HASH." : d === "do_not_pay_again" ? "DO NOT PAY AGAIN." : "DO NOT PAY AGAIN YET.";

function paidLine(r: AfterPayResult): string | null {
  const m = r.summary.money;
  if (m.moved !== "yes") return null;
  const ago = agoText(m.at, r.as_of);
  const parts = [
    m.amount ?? "an amount vet402 cannot name",
    ...(m.network ? [`on ${publicChainLabel(m.network)}`] : []),
    ...(m.to && ADDRESS_RE.test(m.to) ? [`to ${m.to}`] : []),
    ...(m.at ? [`at ${m.at}${ago ? ` (${ago})` : ""}, the time of the block`] : []),
  ];
  return `Paid (money.amount, money.to): ${parts.join(" ")}`;
}

/** network は CAIP-2、how は網をどう決めたか（打たれた物なら null）。 */
export function shortTxText(r: AfterPayResult, input: { network: string; transaction: string }, how: "form" | "index" | null, dropped: boolean): string {
  const listing = r.payee.listing;
  const listed = listing ? shownSellerUrl(listing.url) : null;
  const method = listing && /^[A-Z]{1,10}$/.test(listing.method) ? `${listing.method} ` : "";
  const chain = publicChainLabel(input.network);
  return `${[
    `${MOVED[r.summary.money.moved]} ${lead(r.summary.do)} ${r.summary.answer}`,
    ...(how ? [how === "form" ? `Network: ${chain}, from the form of the transaction id` : `Network: ${chain}, from vet402's index of payments to listed sellers`] : []),
    paidLine(r),
    listing ? `Listing (payee.listing.url): ${listed ? `${method}${listed}` : "address not shown here, see the JSON"}. vet402 looked it up from the payment. You did not name a URL` : null,
    `Tests: ${r.summary.record.tests}`,
    r.delivery.record_url ? `Record: ${r.delivery.record_url}` : null,
    `Next: ${r.summary.next}`,
    r.payment.explorer ? `Explorer (payment.explorer): ${r.payment.explorer}` : null,
    `JSON${r.refund_basis.summary === null ? "" : ", with refund_basis.summary"}: curl -sL ${AFTER_PAY_URL} -H 'content-type: application/json' -d '${JSON.stringify(input)}'`,
    'To compare with the URL you paid, add "url" with that URL to the JSON body.',
    dropped ? "The query string was not read." : null,
  ]
    .filter((l) => l !== null)
    .join("\n")}\n`;
}

/** 道に書く網の名前。読む網の表から作り、名前で往復できない網は CAIP-2 のまま。 */
export function shortNetworkName(caip: string): string {
  const first = publicChainLabel(caip).toLowerCase().split(" ")[0]!;
  return canonicalNetworkId(first) === caip ? first : caip;
}

const EVM_NAMES = () => [...EVM_PAY_CHAINS.map((c) => c.caip2), `eip155:${TEMPO_CHAIN_ID}`].map(shortNetworkName);

/** 網が決まらない時の答え。全部の網の RPC は試さない。取引は形を確かめた物なので写してよい。 */
export function shortTxNetworkText(transaction: string): string {
  const evm = isWellFormedSettlementTx(transaction, "evm");
  const names = evm ? EVM_NAMES() : ["xrpl", "stellar"];
  return `NOT READ. Do not pay again on this answer. A hash alone does not say which network it is on, so open ${SITE_URL}/tx/<network>/${transaction} with the network you paid on: ${names.slice(0, -1).join(", ")} or ${names.at(-1)}.${evm ? "" : " If you paid on an EVM network such as Base, keep the 0x in front of the hash."}\n`;
}

export function shortTxInvalidText(message: string): string {
  return `NOT READ. Do not pay again on this answer. ${message}\n`;
}

export function shortTxLimitText(perMinute: number, retryAfterSeconds: number): string {
  return `NOT READ. Payment lookups are limited to ${perMinute} a minute per IP. Do not pay again while you wait. Try again in ${retryAfterSeconds} seconds.\n`;
}

export const SHORT_TX_UNAVAILABLE_TEXT = `${MOVED[AFTER_PAY_UNREAD_SUMMARY.money.moved]} ${lead(AFTER_PAY_UNREAD_SUMMARY.do)} ${AFTER_PAY_UNREAD_SUMMARY.answer}\nNext: Do not pay again yet. Open the same address again in 30 seconds. This answer says nothing about the payment.\n`;
