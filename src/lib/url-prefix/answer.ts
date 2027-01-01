// ============================================================
// 案2（2026-12-28）: /api/v1/check の答えを、決まった順の短い文字に直す純関数。
// 判定・件数・値段は /api/v1/check の本文から読むだけで、ここでは計算しない。
// 売り手が書いた文は出さない。出すのはここと REASON_TEXT の決まった文、数、日時、住所、vet402.com の URL だけ。
// ============================================================
import { twinSentence } from "@/lib/decision/network-terms";
import { withLowerAmount } from "@/lib/api/check-answer-notes";
import { ALREADY_PAID_LINE } from "@/lib/answer-summary/already-paid";
import { amountText, amountUnreadable, ledgerAmountOf, offerAmountOf } from "@/lib/answer-summary/amount";
import { otherMethodAnswer, otherMethodCheckNext } from "@/lib/answer-summary/other-methods";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { deliveredNetworkOf } from "@/lib/answer-summary/delivered-network";
import { UNJUDGED_ATTEMPT, unjudgedAttempts } from "@/lib/answer-summary/summary";
import { withAsyncResultNote } from "@/lib/decision/async-result-note";
import { homeVerdictTopReason } from "@/lib/decision/home-verdict-top-reason";
import { reasonTextOf } from "@/lib/decision/reason-text";
import { NO_RECORD_STEP, PAY_TO_FLAG_STEP, verdictNextStep } from "@/lib/decision/verdict-next-step";
import { otherMethodNextStep } from "@/lib/resolve/related-listings";
import { SITE_URL } from "@/lib/site-url";
import { URL_PREFIX_DROPPED_NOTE, URL_PREFIX_FULL_URL_NEXT, URL_PREFIX_NO_RECORD_DROPPED } from "@/lib/url-prefix/answer-refusal";
import { lastDeliveredLabel, verdictCardDataFromCheck, type VerdictCardData } from "@/lib/verdict/card-data";
import { protectTermsT1 } from "@/lib/protect-terms/copy";
import { checkApiUrl, type CheckJson } from "@/lib/verdict/fetch-check";

type CheckWithProtect = CheckJson & {
  protect_terms?: {
    order_min_usdc: string;
    order_max_usdc: string;
    required_keys: string[];
    payer_can_reclaim_after_seconds_max: number;
    as_of: string;
    network: string;
  };
};

function protectLineOf(check: CheckWithProtect): string | null {
  const pt = check.protect_terms;
  if (!pt) return null;
  const asOfMs = Date.parse(pt.as_of);
  if (!Number.isFinite(asOfMs)) return null;
  return protectTermsT1({
    network: pt.network,
    orderMinUsdc: pt.order_min_usdc,
    orderMaxUsdc: pt.order_max_usdc,
    requiredKeys: [...pt.required_keys],
    payerCanReclaimAfterSecondsMax: pt.payer_can_reclaim_after_seconds_max,
    asOfMs,
  });
}

/** 住所の形でない値（空白や文を含むもの）は出さない。 */
const ADDRESS_RE = /^[A-Za-z0-9:._-]{1,128}$/;
/** method も目録の値なので、語の形の時だけ出す。 */
const METHOD_RE = /^[A-Z]{1,10}$/;

const NO_RECORD_LINE = "vet402 has no paid test of this URL to show. This is neither an ALLOW nor a BLOCK.";
/**
 * 出品はクエリつきで別の物として数える。何かを捨てた時は判定の語で始めない:
 * 先頭の語だけを読む機械が、捨てた後の住所の判定を完全な URL の判定と取り違える。
 */
const DROPPED_LEAD = "CHECK THE FULL URL.";
const DROPPED_SCOPE = "vet402 did not look up the full URL. For the address without the part that was dropped, the answer is";

function verdictLine(check: CheckJson, dropped: boolean): string {
  // 前置きの形は method を受けない。別の method の記録がある時は、その判定まで 1 行目で言う。
  const others = check.not_in_catalog && !check.recommendation ? (check.other_methods ?? []) : [];
  if (others.length > 0) return otherMethodAnswer(others, dropped ? `${DROPPED_LEAD} ${DROPPED_SCOPE} NO RECORD.` : "NO RECORD.", null);
  if (check.not_in_catalog && !check.recommendation) return dropped ? `${DROPPED_LEAD} ${URL_PREFIX_NO_RECORD_DROPPED}` : `NO RECORD. ${NO_RECORD_LINE}`;
  const word = check.recommendation ?? "NO VERDICT";
  return dropped ? `${DROPPED_LEAD} ${DROPPED_SCOPE} ${word}: ${verdictReason(check)}` : `${word}. ${verdictReason(check)}`;
}

/** 最後に届いた購入の網の名前。答えの中の購入の行か条件から読む。どちらにも無ければ null。 */
function deliveredNetworkName(check: CheckJson): string | null {
  if (check.other_network_delivery) return check.other_network_delivery.network_name;
  const network = deliveredNetworkOf(check);
  return network ? publicChainLabel(network) : null;
}

function verdictReason(check: CheckJson): string {
  const rec = check.recommendation;
  if (!rec) return "vet402 has a listing for this URL and no recommendation to give right now.";
  const code = homeVerdictTopReason(rec, check.reason_codes);
  // l1_delivered の固定の文は 202 の扱いを別の長い文で補うので、どちらの届き方でも正しい短い文で言う。
  if (code === "l1_delivered") {
    // 条件を比べられない記録の ALLOW は、Next と同じ事（先に人へ）を 1 行目で言う。
    const vt = check.verified_terms;
    const ask = rec === "ALLOW" && (!vt || amountUnreadable(vt.network)) ? "Ask a person before you pay, because this record has no terms to compare the 402 with. " : "";
    const on = deliveredNetworkName(check);
    return `${ask}vet402 paid this URL${on ? ` on ${on}` : ""} within the 30 day window and content came back.`;
  }
  // l0_unverified の固定の文は「隣のコードが理由を言う」で終わるが、この答えにコードは載らない。
  if (code === "l0_unverified") {
    return "vet402 has not measured a valid HTTP 402 from this URL recently. The cause is in reason_codes in the JSON.";
  }
  const text = code ? reasonTextOf(code) : null;
  return text ? withAsyncResultNote(code!, text) : "The reason codes are in the JSON.";
}

function paidTestsLine(d: VerdictCardData, unusable: number): string {
  if (d.paidAttempts === null || d.delivered === null) return "Paid tests: none on record";
  const span = d.windowDays === null ? "" : ` in the last ${d.windowDays} days`;
  const waiting = d.awaitingConfirmation > 0 ? `, ${d.awaitingConfirmation} awaiting confirmation on chain` : "";
  if (d.paidAttempts === 0) return `Paid tests: 0${span}${waiting}`;
  const rest = unjudgedAttempts(d.paidAttempts, d.delivered, unusable);
  const missed = [...(unusable > 0 ? [`${unusable} settled without a usable response`] : []), ...(rest > 0 ? [`${rest} ${UNJUDGED_ATTEMPT}`] : [])];
  return [`Paid tests: ${d.delivered} of ${d.paidAttempts} delivered${span}${waiting}`, ...missed].join(". ");
}

function lastDeliveredOn(check: CheckJson, d: VerdictCardData): string {
  const label = lastDeliveredLabel(d);
  const on = d.lastDeliveredAt && !d.lastDeliveredElsewhere ? deliveredNetworkName(check) : null;
  return on ? `${label} on ${on}` : label;
}

function priceLine(d: VerdictCardData, check: CheckJson): string {
  const vt = check.verified_terms;
  const t = d.terms;
  // 届いた購入があっても、受取先や資産を確かめられない記録（XRPL など）では条件が無い。
  const paidOn = !t && !d.lastDeliveredElsewhere ? deliveredNetworkOf(check) : null;
  if (paidOn && amountUnreadable(paidOn)) return `Price: vet402 paid on ${publicChainLabel(paidOn)}, and that amount cannot be compared with a 402. The 402 from the seller states the price.`;
  if (!t || !ADDRESS_RE.test(t.payTo)) return `Price: not known ${d.lastDeliveredElsewhere && d.askedNetwork ? `for ${d.askedNetwork}` : "from this record"}. The 402 from the seller states it.`;
  // 資産の記号は JSON の答えと同じ表から（Stellar の USDC も住所の略でなく USDC と書く）。
  const known = vt ? ledgerAmountOf(vt.network, vt.asset, vt.amount) : null;
  return `Price: ${known ? amountText(known) : t.amount} on ${t.network}, paid to ${t.payTo} (the last delivered purchase${d.lastDeliveredElsewhere ? ` on ${t.network}` : ""})`;
}

/** 402 と並べる値を、402 と同じ綴りで 1 行に。読めない値がある時と、402 が整数の額でない網では出さない。 */
export function matchLine(terms: { network: string; asset: string; amount: string } | null | undefined): string | null {
  if (!terms || !ADDRESS_RE.test(terms.asset) || amountUnreadable(terms.network)) return null;
  const own = offerAmountOf(terms.network, terms.asset, terms.amount);
  const ledger = ledgerAmountOf(terms.network, terms.asset, terms.amount);
  if (!own || !ledger) return null;
  // 台帳は 6 桁。402 は資産そのものの桁で書く。
  const raw = own.decimals >= ledger.decimals ? ledger.units * 10n ** BigInt(own.decimals - ledger.decimals) : null;
  return raw === null ? null : `In the 402: ${canonicalNetworkId(terms.network)}, asset ${terms.asset}, amount ${raw}. Those purchases may have used other query values.`;
}

export function urlPrefixAnswerText(check: CheckJson, url: string, dropped: boolean): string {
  const jsonUrl = checkApiUrl(url);
  const d = verdictCardDataFromCheck(check, url, jsonUrl);
  const otherMethod = check.not_in_catalog ? otherMethodNextStep(check.related_listings) : null;
  // 判定と受取先の印を先に見る。名簿で止めた相手は、記録が無くても recommendation が BLOCK。
  const next = check.pay_to_flags.length > 0
    ? PAY_TO_FLAG_STEP
    : check.recommendation
      ? verdictNextStep(check.recommendation, check.reason_codes, check.verified_terms)
      : check.not_in_catalog
        ? check.other_methods?.length ? otherMethodCheckNext(check.other_methods, NO_RECORD_STEP) : `${otherMethod ? `${otherMethod} ` : ""}${NO_RECORD_STEP} Watch this one: ${SITE_URL}/watch?host=${encodeURIComponent(new URL(url).host)}`
        : NO_RECORD_STEP;
  const match = d.terms && ADDRESS_RE.test(d.terms.payTo) ? matchLine(check.verified_terms) : null;
  const protectLine = dropped ? null : protectLineOf(check as CheckWithProtect);
  const lines = [
    verdictLine(check, dropped),
    // 掲載の method。別の method で払うと別の出品になる。同じ URL の別の method は、掲載のある時の check の答えに欄が無いので言えない。
    ...(!check.not_in_catalog && METHOD_RE.test(check.method ?? "") ? [`Method: ${check.method}`] : []),
    `Last delivery: ${check.not_in_catalog ? "none on record" : lastDeliveredOn(check, d)}`,
    paidTestsLine(d, check.delivery?.settled_not_delivered ?? 0),
    priceLine(d, check),
    ...(protectLine ? [protectLine] : []),
    ...(match ? [match] : []),
    `Next: ${dropped ? `${URL_PREFIX_FULL_URL_NEXT} ` : ""}${withLowerAmount(next)}${twinSentence(check.other_network_delivery?.note ?? "")}`,
    `Record: ${check.record_url ?? "none yet"}`,
    `JSON: ${jsonUrl}`,
    ALREADY_PAID_LINE,
  ];
  if (check.not_in_catalog) {
    // 道具によっては、住所の ? から後ろを落として見せる。言葉でも使い方を言う。URL の語から用途は当てない（find に聞き手の言葉で渡す）。
    lines.push(
      "The JSON address takes the seller URL, URL-encoded, in its url parameter.",
      `Find a seller with a record: ${SITE_URL}/api/v1/find?q=<what you need>`,
    );
  }
  // 近い出品の行。この URL の記録の行と混ざらないように、後ろに置く。文はここの決まった文、網の名前、日時だけで、住所は vet402.com の記録の頁だけ。
  lines.push(...(check.related_listings ?? []).map((r) => `${r.about} See ${r.record_url}`));
  if (check.pay_to_flags.length > 0) {
    lines.splice(1, 0, "Flag: a recipient on this record is listed on the public OFAC SDN list. See pay_to_flags in the JSON.");
  }
  if (dropped) lines.push(`Note: ${URL_PREFIX_DROPPED_NOTE}`);
  return `${lines.join("\n")}\n`;
}

function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h} h ${minutes % 60} min` : `${minutes} min`;
}

export function secondsToUtcMidnight(now: Date): number {
  return Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000));
}

export function urlPrefixDailyLimitText(limit: number, getKeyUrl: string, now: Date): string {
  const left = secondsToUtcMidnight(now);
  const day = new Date(now.getTime() + left * 1000).toISOString().slice(0, 10);
  return [
    `NOT CHECKED. This network has used its ${limit.toLocaleString("en-US")} free checks without a key for this UTC day.`,
    `The count starts again at 00:00 UTC on ${day}, in ${waitText(left)}.`,
    `To go on now, get a free API key at ${getKeyUrl}`,
    "Then send it with the same request as the header Authorization: Bearer <your key>",
    "",
  ].join("\n");
}

export function urlPrefixMinuteLimitText(perMinute: number, retryAfterSeconds: number): string {
  return `NOT CHECKED. Seller checks are limited to ${perMinute} a minute per IP. Try again in ${retryAfterSeconds} seconds.\n`;
}

export const URL_PREFIX_UNAVAILABLE_TEXT = "NOT CHECKED. vet402 could not read its records just now. Try again in a minute.\n";
