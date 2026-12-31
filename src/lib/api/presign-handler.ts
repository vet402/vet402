// ============================================================
// POST /api/v1/check/presign — 署名前スキャン（2026-11-27 F7）。
//
// エージェントが売り手から受け取った 402（PAYMENT-REQUIRED の challenge）を、署名する前にそのまま渡す口。
// 判定は GET /api/v1/check と同じ読み手（getCheckSellerCached・60 秒）から取る。新しい判定の規則は無い:
//   - listing_recommendation / rules_version は check の値をそのまま返す。recommendation と reason_codes も同じだが、
//     合う accept が 1 つも無い ALLOW だけは WARN に下げ、offer_mismatch か offer_not_checked を足す（offer-verdict.ts）
//   - accept ごとの照合は SDK の payOrRefuse が署名の前に使う matchDeclaredPayTerms（packages/sdk/src/terms-match.ts）
//     を当てる。網の名前は CAIP-2 へ、額は台帳の 6 桁へ、照合の前に揃える（terms-in-ledger-units.ts）。語も SDK の語（payee_mismatch・price_above_declared など）
// verified_terms が無い掲載だけ、SDK と同じく facts.payees で照合する（check と同じ 1 回の読みから取る。取れなければ resolve と decide を読む）。
// 鍵なし。回数制限は GET /api/v1/check と同じ IP の枠（"resolve" の桶）を分け合う。応答は signedJson で署名する。
// 保存するのは client_usage_daily の件数だけ（route = rest:presign）。402 の本文・URL は保存しない（IP は GET /api/v1/check と同じく回数制限の桶のキーにだけ使う）。
// ============================================================
import { normalizeAccept, type TermsDecision } from "../../../packages/sdk/src/terms-match";
import { termsDecisionForCheckOutput } from "@/lib/api/terms-decision";
import { matchOffer, readOffer } from "@/lib/api/terms-in-ledger-units";
import { mergePayToSanctionsReasons, PAY_TO_ON_PUBLIC_SANCTIONS_LIST } from "@/lib/decision/payto-sanctions-enforce";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { getCheckSellerCached, type CheckSellerCacheTiming } from "@/lib/api/check-seller-cache";
import { formatPresignCheckTiming } from "@/lib/api/check-seller-miss-timing";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { ABSOLUTE_URL_ERROR } from "@/lib/mcp/text";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import type { Recommendation } from "@/lib/decision/rules";
import type { CheckSellerOutput, NextActionV1Out } from "@/lib/mcp/schemas";
import { otherInputText } from "@/lib/answer-summary/before-pay";
import { offerFit, offerNotCheckedText, offersFit, type OfferRecord } from "@/lib/answer-summary/offer-fit";
import { OFFER_NOT_CHECKED_NEXT, OFFER_NOT_CHECKED_STRUCTURED_NEXT_ACTION, TERMS_MISMATCH_STRUCTURED_NEXT_ACTION, withOfferVerdict } from "@/lib/answer-summary/offer-verdict";
import { PRESIGN_CALL_HOW, presignCall } from "@/lib/answer-summary/presign-call";
import { checkUrlOf, otherMethodBlockNext, otherMethodSummary, otherMethodVerdicts, type OtherMethodVerdict } from "@/lib/answer-summary/other-methods";
import { rereadTwinNote, unreadTwinText } from "@/lib/decision/network-terms";
import { withLowerAmount } from "@/lib/api/check-answer-notes";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export { termsDecisionForCheckOutput };

export const PRESIGN_DOCS = "https://vet402.com/docs/api#endpoints";
/** 受け取る本文の上限（バイト）。GET /api/v1/diagnose が読む 402 の上限と同じ 64 KB。 */
export const PRESIGN_MAX_BODY_BYTES = 64 * 1024;
/** 1 つの 402 で照合する accept の上限。 */
export const PRESIGN_MAX_ACCEPTS = 32;
const WRAPPER_KEYS = ["challenge", "url", "method", "network", "selected_network"] as const;
/** 400 の how。例は GET なので、どこを替えるかも言う（check の答えにも載る PRESIGN_CALL_HOW は長くしない）。 */
const PRESIGN_HOW_400 = `${PRESIGN_CALL_HOW} For a POST URL send "method":"POST". network is optional, in the body or in the URL, and is the network you will pay on.`;

export const PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING =
  "Do not pay on the terms in this 402. None of its accepts match the terms vet402 recorded for this URL, and at least one names a different recipient, asset or scheme, or a higher price. Tell your user. Read accepts[].reason_codes.";

const NO_RECORD_TERMS: OfferRecord = { verified_terms: null, verified_pay_to_by_network: [] };

/** 同じ URL の、別の method の掲載とその判定。答えた method の掲載が無い時だけ答えに入る。 */
export type { OtherMethodVerdict };

/** 名指しの網の offer が 402 に無い時。 */
const NO_OFFER_ON_NETWORK_NEXT = "Do not pay. This 402 has no offer on the network you named.";

/** 名指しの網の offer。 */
const acceptsOn = (accepts: readonly PresignAcceptResult[], network: string): PresignAcceptResult[] =>
  accepts.filter((a) => a.network !== null && canonicalNetworkId(a.network) === canonicalNetworkId(network));

/**
 * 名指しの網の答えを決める offer。別の網の offer が合っても数えない。別の網の offer が記録と違う時は、これまでと同じにそれも数える
 * （「聞いて」が「払わない」より先に出ないように）。空は、名指しの網の offer が無く、合うのは別の網の offer だけの時。
 */
function acceptsForNetwork(accepts: readonly PresignAcceptResult[], network: string, record: OfferRecord): PresignAcceptResult[] {
  const own = acceptsOn(accepts, network);
  if (own.length === 0) return accepts.some((a) => a.terms_match === true) ? [] : [...accepts];
  const all = accepts.filter((a) => own.includes(a) || a.terms_match !== true);
  return offersFit(own, record) === offersFit(all, record) ? own : all;
}

const acceptNames = (rows: readonly PresignAcceptResult[]): string => rows.map((a) => `accepts[${a.index}]`).join(", ");

/** その網の掲載が BLOCK の offer と、残り。URL の判定が BLOCK の時は、全部の offer を同じ文で止めるので分けない。 */
function splitBlocked(accepts: readonly PresignAcceptResult[], recommendation: Recommendation | null): { stop: PresignAcceptResult[]; rest: PresignAcceptResult[] } {
  const stop = recommendation === "BLOCK" ? [] : accepts.filter((a) => a.recommendation === "BLOCK");
  return { stop, rest: accepts.filter((a) => !stop.includes(a)) };
}

/** 止める 1 文。summary と next_action が同じ文を使う。 */
function blockedOfferText(stop: readonly PresignAcceptResult[], alone: boolean): string {
  const on = [...new Set(stop.map((a) => publicChainLabel(a.network!)))].join(" and ");
  return `vet402 answers BLOCK for this URL on ${on}. Do not pay ${alone ? (stop.length === 1 ? "that offer" : "those offers") : acceptNames(stop)}.`;
}

/** 残りの offer を比べていない時の 1 手。同じ URL の別の網が BLOCK なので、売り手に悪い印は無いとは言わない。 */
const restNotCheckedNext = (rest: readonly PresignAcceptResult[]): string => `vet402 has not checked ${acceptNames(rest)}. Hold the payment and ask your user.`;

/** 名指しの網に掲載が無く、その網で届いた購入がある時の 1 文。受取先が offer と同じかまで言い、判定とは言わない。 */
function unlistedDeliveryNote(out: Pick<CheckSellerOutput, "network_unmatched" | "delivered_on_network">, own: readonly PresignAcceptResult[], network: string): string | null {
  const row = out.network_unmatched === true ? out.delivered_on_network : null;
  if (!row || !("delivered_date" in row)) return null;
  const same = own.filter((a) => a.pay_to !== null && (/^0x/i.test(a.pay_to) ? a.pay_to.toLowerCase() === row.pay_to.toLowerCase() : a.pay_to === row.pay_to));
  return `vet402 paid this URL on ${publicChainLabel(network)} on ${row.delivered_date}${row.amount ? ` for ${row.amount}` : ""} and content came back, to ${same.length > 0 ? `the payTo in ${acceptNames(same)}` : "a payTo that this offer does not name"}. That is one past purchase and no verdict.`;
}

/** 答えの最初の 1 文。どの offer が記録と一致したか。違えば払わないと言い、比べていなければ利用者に聞くと言う。record は比べた記録（verified_terms と確かめた受取先）。 */
export function presignSummary(accepts: readonly PresignAcceptResult[], recommendation: Recommendation | null, otherInput = "", others: readonly OtherMethodVerdict[] = [], method: string | null = null, record: OfferRecord = NO_RECORD_TERMS, named: { network: string; note: string | null } | null = null): string {
  if (accepts.some((a) => a.terms_match === null)) return others.length > 0 ? otherMethodSummary(others, method) : "vet402 has no listing for this URL, so it compared nothing. Ask your user before you pay a seller without a record.";
  if (named) {
    const on = publicChainLabel(named.network);
    const own = acceptsOn(accepts, named.network);
    const note = named.note ? ` ${named.note}` : "";
    const verdict = recommendation ? ` vet402 answers ${recommendation} for this URL.` : "";
    const rows = acceptsForNetwork(accepts, named.network, record);
    const none = `This 402 has no offer on ${on}.${note}`;
    if (rows.length === 0) return `Do not pay on ${on} with this 402. ${none}${verdict}${otherInput}`;
    if (own.length === 0) return `${presignSummary(rows, recommendation, "", others, method, record)} ${none}${otherInput}`;
    // 名指しの網の offer だけを読む。ほかの網の行は accepts[] に残る。
    const rest = rows.length < accepts.length ? " The offers on other networks are in accepts[]." : "";
    if (rest || note) return `${presignSummary(rows, recommendation, "", others, method, record)} This is the answer for ${on}.${note}${rest}${otherInput}`;
  }
  const { stop, rest: open } = splitBlocked(accepts, recommendation);
  if (stop.length > 0) {
    const said = blockedOfferText(stop, open.length === 0);
    const differs = offersFit(stop, record) === "mismatch" ? " accepts[].reason_codes says what differs from the record." : "";
    if (open.length === 0) return `${said}${differs}${otherInput}`;
    if (!open.some((a) => a.terms_match === true)) return `${said} For ${acceptNames(open)}: ${presignSummary(open, recommendation, otherInput, others, method, record)}`;
    // 合う offer がある時は、どれを使うかを今までの文で先に言い、止める offer を続けて言う。
    return `${presignSummary(accepts.map((a) => ({ ...a, recommendation: undefined })), recommendation, otherInput, others, method, record)} ${said}`;
  }
  const hit = accepts.filter((a) => a.terms_match === true);
  const miss = accepts.filter((a) => a.terms_match !== true);
  const list = acceptNames;
  const blocked = recommendation === "BLOCK" ? "Do not pay. vet402 answers BLOCK for this URL. " : "";
  if (hit.length === 0) {
    const [offer, none] = accepts.length === 1 ? ["this offer", "It does not match the record"] : [`any of the ${accepts.length} offers in this 402`, "None of them matches the record"];
    if (recommendation === "BLOCK" && offersFit(accepts, record) === "not_checked") return `Do not pay ${offer}. vet402 answers BLOCK for this URL.${otherInput}`;
    if (recommendation === "BLOCK") return `Do not pay ${offer}. ${none}, and vet402 answers BLOCK for this URL.${otherInput}`;
    if (offersFit(accepts, record) === "not_checked") return `${offerNotCheckedText(accepts, record)}${recommendation === "ALLOW" ? " Past purchases: ALLOW." : recommendation === "WARN" ? " vet402 answers WARN for this URL." : ""}${otherInput}`;
    return `Do not pay ${offer} before your user decides. ${none}. accepts[].reason_codes says what differs.${recommendation === "ALLOW" ? " Past purchases: ALLOW." : recommendation === "WARN" ? " vet402 also answers WARN for this URL." : ""}${otherInput}`;
  }
  // 合わない offer が別の網の物なら、その網の答えの聞き方も言う（網を名指しした問いでは、合う offer と別の網の offer は並ばない）。
  const other = miss.some((a) => a.network !== null && !acceptsOn(hit, a.network).length);
  const rest = miss.length > 0 ? `, and ${list(miss)} ${miss.length > 1 ? "do" : "does"} not` : "";
  const next =
    recommendation === "ALLOW"
      ? `${miss.length > 0 ? `If you pay, use ${list(hit)}${hit.length === 1 && hit[0]!.network ? ` on ${publicChainLabel(hit[0]!.network)}` : ""} and leave the other offers in this 402.${other ? " To pay on another network in it, ask again with network set to that one." : ""} ` : ""}vet402 answers ALLOW for this URL. Your own spending limit is not checked here.`
      : recommendation === "WARN"
        ? "vet402 answers WARN for this URL, so hold the payment until your user decides."
        : recommendation === null
          ? "vet402 gives no verdict for this URL, so ask your user before you pay."
          : "";
  return `${blocked}${list(hit)} ${hit.length > 1 ? "match" : "matches"} the record${rest}. ${next}${otherInput}`.trim();
}

function checkNextActionIsStructured(next: string | NextActionV1Out | null): next is NextActionV1Out {
  return typeof next === "object" && next !== null && "action_kind" in next;
}

/** 文の next_action にだけ足す。構造化した next_action は、合う offer が無ければもう止めている。 */
const withUnread = <T,>(next: T, text: string): T | string => (typeof next === "string" ? `${next}${text}` : next);

/** check の文のうち、支払いを止める物の言い方（verdictNextStep）。 */
const STOPS = /Do not pay|Hold the payment until a person decides/;

/**
 * accepts の照合だけを読んで、GET /api/v1/check の next_action を上書きするか決める（規則は 1 か所）。
 * recommendation・BLOCK・合う accept は check の値のまま。違う offer しか無ければ払わないと言い、比べていなければ利用者に聞くと言う。
 * terms_match が null（掲載が無い）の時は何も比べていないので、check の「記録が無い」の文のまま。
 */
export function presignNextActionAfterTermsCheck(
  accepts: readonly PresignAcceptResult[],
  checkNextAction: string | NextActionV1Out | null,
  recommendation: Recommendation | null,
  record: OfferRecord = NO_RECORD_TERMS,
  /** 網を名指しした問いか。その時、accepts はその網の offer だけ（空なら、払える offer が無い）。 */
  named = false,
): string | NextActionV1Out | null {
  if (recommendation === "BLOCK") return checkNextAction;
  const { stop, rest } = splitBlocked(accepts, recommendation);
  if (stop.length > 0) {
    const abort = checkNextActionIsStructured(checkNextAction);
    const open = rest.some((a) => a.terms_match === true);
    if (abort) return open ? checkNextAction : { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION };
    const said = blockedOfferText(stop, rest.length === 0);
    if (rest.length === 0) return said;
    const then = presignNextActionAfterTermsCheck(rest, checkNextAction, recommendation, record, named);
    if (open) return `${then} ${said}`;
    return `${said} ${then === OFFER_NOT_CHECKED_NEXT || then === null ? restNotCheckedNext(rest) : then}`;
  }
  if (accepts.some((a) => a.terms_match === true)) return checkNextAction;
  const structured = checkNextActionIsStructured(checkNextAction);
  if (offersFit(accepts, record) === "mismatch") {
    return structured ? { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION } : PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING;
  }
  // check がもう「払わない」か「人が決めるまで止める」と言っている時は、その文のまま（弱い文に置き換えない）。
  const alreadyStops = structured ? checkNextAction.action_kind === "abort" : checkNextAction !== null && STOPS.test(checkNextAction);
  if (!alreadyStops && named && accepts.length === 0) return structured ? { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION } : NO_OFFER_ON_NETWORK_NEXT;
  if (alreadyStops || !accepts.some((a) => a.terms_match === false)) return checkNextAction;
  return structured ? { ...OFFER_NOT_CHECKED_STRUCTURED_NEXT_ACTION } : OFFER_NOT_CHECKED_NEXT;
}

export const PRESIGN_TERMS_NOTE =
  "terms_match compares each accept in the 402 with the terms vet402 paid and saw delivered (verified_terms, verified_pay_to_by_network), or with the listed recipients when there is no such purchase. " +
  "It puts the amount of the 402 in the 6-decimal unit of that record. An amount it cannot compare is price_unverified. When no accept matches, an ALLOW is given as WARN, with offer_mismatch when an accept differs from the record or offer_not_checked when vet402 could not compare any of them, and listing_recommendation keeps the verdict on the record. " +
  "It does not apply your own limits such as a per-transaction ceiling. " +
  "An accept with no readable amount is still compared by network, payTo, scheme and asset, and is evidence_unavailable when that finds no difference. " +
  "price_unverified: the payTo is one on record and the amount is not compared. evidence_unavailable: vet402 has no payTo on record for that network, or could not read the accept.";

/** payee_unverified_on_rail の行がある答えにだけ足す。 */
export const PRESIGN_RAIL_NOTE =
  "payee_unverified_on_rail means vet402 has no delivery to that payTo on that chain. Ask your user before you pay that offer, even when the same payTo delivered on another chain.";

export type PresignAcceptResult = {
  index: number;
  readable: boolean;
  scheme: string | null;
  network: string | null;
  asset: string | null;
  amount: string | null;
  pay_to: string | null;
  /** true: SDK の照合を通る。false: 通らない（reason_codes に理由）。null: 照合する判定が無い（カタログに無い）。 */
  terms_match: boolean | null;
  reason_codes: string[];
  /** その offer の網の、同じ URL の掲載が BLOCK の時だけ載る。その offer は合うと言わない。 */
  recommendation?: "BLOCK";
};

type Parsed =
  | { ok: true; challenge: Record<string, unknown>; url: string | null; method: string | null; network?: string }
  | { ok: false; status: number; body: Record<string, unknown> };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const NETWORK_FORM = "network must be a CAIP-2 id or a published slug such as base or solana.";
const NETWORK_CONFLICT = "network in the body and network in the URL differ. Send one of them.";

/** 400 にも、そのまま打てる 1 本を付ける。url と method が読めていれば、それを入れる。 */
function bad(error: string, message: string, extra: Record<string, unknown> = {}, call: { url?: string; method?: string } = {}): Parsed {
  return { ok: false, status: 400, body: { error, message, ...extra, example: presignCall(call), how: PRESIGN_HOW_400, documentation: PRESIGN_DOCS } };
}

/** PAYMENT-REQUIRED ヘッダの値（base64 の JSON）を読む。読めなければ null。 */
function decodeHeaderChallenge(raw: string): Record<string, unknown> | null {
  const s = raw.trim();
  if (s.length === 0 || s.length > PRESIGN_MAX_BODY_BYTES * 2 || !/^[A-Za-z0-9+/_=-]+$/.test(s)) return null;
  try {
    const v = JSON.parse(Buffer.from(s, "base64").toString("utf8")) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** 本文を読む。形は 2 つ: 402 の本文そのもの（accepts を持つ）か、{ challenge, url?, method? }。 */
export function parsePresignBody(text: string): Parsed {
  if (Buffer.byteLength(text, "utf8") > PRESIGN_MAX_BODY_BYTES) {
    return { ok: false, status: 413, body: { error: "body_too_large", message: "The body is larger than 64 KB.", documentation: PRESIGN_DOCS } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad("invalid_body", "The body must be JSON: the 402 body itself, or { \"challenge\": <402 body or PAYMENT-REQUIRED header value>, \"url\"?: string, \"method\"?: string, \"network\"?: string }.");
  }
  if (!isObj(json)) return bad("invalid_body", "The body must be a JSON object.");

  let challenge: Record<string, unknown> | null;
  let url: unknown = null;
  let method: unknown = null;
  let network: unknown = null;
  if (Array.isArray(json.accepts)) {
    challenge = json;
  } else if ("challenge" in json) {
    const unknownKeys = Object.keys(json).filter((k) => !(WRAPPER_KEYS as readonly string[]).includes(k));
    if (unknownKeys.length > 0) {
      return bad("invalid_body", "Unknown keys in the body.", { allowed: [...WRAPPER_KEYS] });
    }
    challenge = typeof json.challenge === "string" ? decodeHeaderChallenge(json.challenge) : isObj(json.challenge) ? json.challenge : null;
    url = json.url ?? null;
    method = json.method ?? null;
    network = json.network ?? null;
  } else {
    return bad("invalid_body", "Send the 402 body (with accepts) or { \"challenge\": ... }.", { allowed: [...WRAPPER_KEYS] });
  }
  if (!challenge || !Array.isArray(challenge.accepts)) {
    return bad("invalid_challenge", "challenge must be the 402 JSON body or the base64 PAYMENT-REQUIRED header value, with an accepts array.", {}, {
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof method === "string" ? { method: method.toUpperCase() } : {}),
    });
  }
  if (challenge.accepts.length === 0 || challenge.accepts.length > PRESIGN_MAX_ACCEPTS) {
    return bad("invalid_challenge", `accepts must have 1 to ${PRESIGN_MAX_ACCEPTS} entries.`);
  }
  if (url !== null && (typeof url !== "string" || !isHttpsAbsoluteUrl(url))) {
    return bad("invalid_url", ABSOLUTE_URL_ERROR);
  }
  if (method !== null && (typeof method !== "string" || !/^[A-Za-z]{1,10}$/.test(method))) {
    return bad("invalid_method", "method must be an HTTP method name such as GET or POST.", { expected: "method" });
  }
  if (network !== null && typeof network !== "string") return bad("invalid_network", NETWORK_FORM, { expected: "network" });
  return { ok: true, challenge, url: url as string | null, method: method === null ? null : (method as string).toUpperCase(), ...(network === null ? {} : { network: network as string }) };
}

/** 照合する URL。呼び手の url → v2 の resource.url → v1 の accepts[].resource の順。 */
export function resourceUrlOf(challenge: Record<string, unknown>, callerUrl: string | null): { url: string | null; source: "body" | "challenge" | null } {
  if (callerUrl) return { url: callerUrl, source: "body" };
  const r = challenge.resource;
  if (isObj(r) && typeof r.url === "string" && isHttpsAbsoluteUrl(r.url)) return { url: r.url, source: "challenge" };
  if (typeof r === "string" && isHttpsAbsoluteUrl(r)) return { url: r, source: "challenge" };
  for (const a of challenge.accepts as unknown[]) {
    if (isObj(a) && typeof a.resource === "string" && isHttpsAbsoluteUrl(a.resource)) return { url: a.resource, source: "challenge" };
  }
  return { url: null, source: null };
}

/** accept のどれかに制裁の語があれば、掲載の recommendation を上書きする（SDK は応答の recommendation を見る）。 */
export function presignRecommendation<T extends string | null | undefined>(
  rows: readonly { reason_codes?: readonly string[] }[],
  base: T,
): T | "BLOCK" {
  for (const a of rows) {
    if ((a.reason_codes ?? []).includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST)) return "BLOCK";
  }
  return base;
}

/**
 * 402 の受取先のどれかが公開の SDN と一致する時の答え。判定・理由・文・次の一手をここで一度にそろえる。
 * 掲載がもう BLOCK なら、その「払わない」の文は残し、理由の語だけ足す。残りの offer を勧める文は残さない。
 */
export function withSanctionedOffer<
  T extends { summary: string; recommendation: Recommendation | null; reason_codes: string[]; reasons?: CheckSellerOutput["reasons"]; next_action: string | NextActionV1Out | null },
>(answer: T, rows: readonly PresignAcceptResult[], listing: Recommendation | null): T {
  const stop = rows.filter((a) => a.reason_codes.includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST));
  if (stop.length === 0) return answer;
  const reason_codes = answer.reason_codes.includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST) ? answer.reason_codes : [...answer.reason_codes, PAY_TO_ON_PUBLIC_SANCTIONS_LIST];
  const said = { ...answer, recommendation: presignRecommendation(rows, answer.recommendation), reason_codes, reasons: mergePayToSanctionsReasons(answer.reasons ?? [], reason_codes) };
  if (listing === "BLOCK") return said;
  const text = `Do not pay this 402. ${stop.length === 1 ? "The recipient" : "Each recipient"} in ${acceptNames(stop)} matches an entry on a public sanctions list vet402 reads (OFAC SDN digital currency addresses).`;
  return {
    ...said,
    summary: text,
    next_action: checkNextActionIsStructured(answer.next_action) ? { ...TERMS_MISMATCH_STRUCTURED_NEXT_ACTION, reason_code: PAY_TO_ON_PUBLIC_SANCTIONS_LIST } : `${text} Tell your user.`,
  };
}

/** accept ごとに SDK と同じ照合をかける。payTo が公開の SDN と一致する時は、decision が null でも BLOCK と pay_to_on_public_sanctions_list を返す。一致しない時、decision が null（カタログに無い）なら照合しない。termsOn は、その網で買った記録がある網の条件。blockedOn は、その網の掲載が BLOCK の網と、その BLOCK の理由の語。 */
export function compareAccepts(rawAccepts: readonly unknown[], decision: TermsDecision | null, termsOn: ReadonlyMap<string, CheckSellerOutput["verified_terms"]> = new Map(), blockedOn: ReadonlyMap<string, readonly string[]> = new Map()): PresignAcceptResult[] {
  return rawAccepts.map((raw, index) => {
    const offer = readOffer(raw);
    const { scheme, network, asset, payTo } = offer.names;
    const amount = offer.accept?.amount ?? normalizeAccept(raw)?.amount ?? null;
    const row = { index, readable: offer.accept !== null, scheme, network, asset, amount, pay_to: payTo };
    if (payTo && payToFlagsOf([payTo]).length > 0) {
      const prior: string[] = [];
      if (decision === null) {
        prior.push(offer.accept ? "resource_uncatalogued" : "evidence_unavailable");
      } else {
        const netHit = network ? canonicalNetworkId(network) : "";
        prior.push(...(matchOffer(termsOn.has(netHit) ? { ...decision, verified_terms: termsOn.get(netHit) } : decision, offer) ?? []));
      }
      if (!prior.includes(PAY_TO_ON_PUBLIC_SANCTIONS_LIST)) prior.push(PAY_TO_ON_PUBLIC_SANCTIONS_LIST);
      return { ...row, terms_match: false, reason_codes: prior, recommendation: "BLOCK" as const };
    }
    if (decision === null) return offer.accept ? { ...row, terms_match: null, reason_codes: ["resource_uncatalogued"] } : { ...row, terms_match: false, reason_codes: ["evidence_unavailable"] };
    const net = network ? canonicalNetworkId(network) : "";
    const mismatch = matchOffer(termsOn.has(net) ? { ...decision, verified_terms: termsOn.get(net) } : decision, offer);
    // BLOCK の網の offer は、条件が合っても合うと言わない。違う所（受取先・額）の語はそのまま残す。
    const why = blockedOn.get(net);
    if (why) return { ...row, terms_match: false, reason_codes: mismatch ?? [...(why.length > 0 ? why : ["price_unverified"])], recommendation: "BLOCK" as const };
    return { ...row, terms_match: mismatch === null, reason_codes: mismatch ?? [] };
  });
}

function respond(
  request: Request,
  status: number,
  body: Record<string, unknown>,
  signStart: number,
  innerTiming: string,
): Response {
  const res = signedJson(request, body, { status, headers: withNoindex({ "Cache-Control": "private, no-store" }) });
  const sign = `sign;dur=${(performance.now() - signStart).toFixed(1)}`;
  res.headers.set("Server-Timing", innerTiming ? `${innerTiming}, ${sign}` : sign);
  return res;
}

export async function handlePresign(request: Request, deps: CheckSellerDeps): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const badQuery = rejectUnknownQuery(query, ["network"], {}, { path: null });
  if (badQuery) {
    const signStart = performance.now();
    return respond(request, 400, { ...(await badQuery.json()), documentation: PRESIGN_DOCS }, signStart, "");
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > PRESIGN_MAX_BODY_BYTES) {
    const signStart = performance.now();
    return respond(request, 413, { error: "body_too_large", message: "The body is larger than 64 KB.", documentation: PRESIGN_DOCS }, signStart, "");
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    const signStart = performance.now();
    return respond(request, 400, { error: "invalid_body", message: "The body could not be read.", documentation: PRESIGN_DOCS }, signStart, "");
  }
  const parsed = parsePresignBody(text);
  if (!parsed.ok) {
    const signStart = performance.now();
    return respond(request, parsed.status, parsed.body, signStart, "");
  }

  deps.capturePresignChallenge?.(parsed.challenge);
  const { url, source } = resourceUrlOf(parsed.challenge, parsed.url);
  if (!url) {
    const signStart = performance.now();
    return respond(request, 400, {
      error: "invalid_url",
      message: "The 402 has no https resource URL. Pass the URL you called as url.",
      example: presignCall({ method: parsed.method }),
      how: PRESIGN_HOW_400,
      documentation: PRESIGN_DOCS,
    }, signStart, "");
  }

  // 網は URL でも本文でもよい。両方あって違う時は、どちらの網の記録を見るか決められないので断る。
  const networkInUrl = query.get("network")?.trim() || null;
  const networkInBody = parsed.network?.trim() || null;
  const conflict = networkInUrl !== null && networkInBody !== null && canonicalNetworkId(networkInUrl) !== canonicalNetworkId(networkInBody);
  const networkParsed = parseListingNetworkQuery(networkInUrl ?? networkInBody);
  if (conflict || !networkParsed.ok) {
    const signStart = performance.now();
    return respond(
      request,
      400,
      {
        error: "invalid_network",
        expected: "network",
        message: conflict ? NETWORK_CONFLICT : NETWORK_FORM,
        documentation: PRESIGN_DOCS,
      },
      signStart,
      "",
    );
  }

  try {
    const challengeAccepts = (parsed.challenge.accepts ?? []) as Array<{ pay_to?: unknown }>;
    const extraWallets: string[] = [];
    for (const accept of challengeAccepts) {
      const payTo = accept?.pay_to ?? (accept as { payTo?: unknown } | null)?.payTo;
      if (typeof payTo === "string") extraWallets.push(payTo);
    }
    const listDeps: CheckSellerDeps = {
      ...deps,
      extraManualListWallets: extraWallets,
    };
    const cacheTiming: CheckSellerCacheTiming = {};
    const tCache = performance.now();
    const out: CheckSellerOutput = await getCheckSellerCached(
      listDeps,
      {
        url,
        method: parsed.method ?? undefined,
        ...(networkParsed.pickOpts.network ? { network: networkParsed.pickOpts.network } : {}),
      },
      cacheTiming,
    );
    const cacheMs = performance.now() - tCache;
    const cachePath = cacheTiming.path ?? "";
    const tTerms = performance.now();
    const decision = await termsDecisionForCheckOutput(deps, url, parsed.method, out, cacheTiming, networkParsed.pickOpts.network);
    // 記録の条件と違う網の offer で、その網でも買った記録がある物は、その網の条件と比べる（check?network= と同じ読み。2026-12-30）。
    const mainNet = canonicalNetworkId(networkParsed.pickOpts.network ?? out.verified_terms?.network ?? "");
    const offered = new Set((parsed.challenge.accepts as unknown[]).flatMap((a) => readOffer(a).names.network ?? []).map(canonicalNetworkId));
    const bought = [...new Set((out.verified_pay_to_by_network ?? []).map((v) => canonicalNetworkId(v.network)))].filter((n) => n !== mainNet && offered.has(n));
    // 同じ URL のその網の掲載が ALLOW でなければ、買った記録の有無や、最後に買った網かどうかに関わらず、その網の判定を読む。名指しの網は out がその判定。
    const twins = (out.same_resource_listings ?? []).filter((r) => r.network && r.recommendation !== "ALLOW").map((r) => ({ network: canonicalNetworkId(r.network!), recommendation: r.recommendation })).filter((r) => offered.has(r.network) && r.network !== canonicalNetworkId(networkParsed.pickOpts.network ?? ""));
    const ownOn = new Map(
      await Promise.all(
        [...new Set([...bought, ...twins.map((r) => r.network)])].map(async (network) => {
          const own = await getCheckSellerCached({ ...listDeps, captureUsageNetwork: undefined }, { url, method: parsed.method ?? undefined, network }).catch((error: unknown) => (logServerErrorSafe("presign_own_network", error), null));
          return [network, own] as const;
        }),
      ),
    );
    // 判定は check?network= と同じ物を使い、読めなかった時だけ same_resource_listings の判定を使う。
    const blockedOn = new Map(
      [...ownOn]
        .filter(([network, own]) => (own ? own.recommendation === "BLOCK" : twins.some((r) => r.network === network && r.recommendation === "BLOCK")))
        .map(([network, own]) => [network, (own?.reasons ?? []).filter((r) => r.effect === "sets_block").map((r) => r.code)] as const),
    );
    // その網が BLOCK なら、違う所の語を出すためだけに verified_terms を使う。ALLOW は印が無いときだけ使う。
    const termsOn = new Map(
      [...ownOn]
        .filter(([network, own]) => !blockedOn.has(network) || own?.verified_terms)
        .map(
          ([network, own]) =>
            [
              network,
              own && (blockedOn.has(network) || (own.recommendation === "ALLOW" && (own.pay_to_flags ?? []).length === 0))
                ? own.verified_terms
                : null,
            ] as const,
        ),
    );
    // その網の判定を check?network= からも same_resource_listings からも読めなかった網。termsOn が null なので、その offer は合わない。
    const unreadOn = new Set([...ownOn].filter(([network, own]) => !own && !twins.some((r) => r.network === network && r.recommendation !== null)).map(([network]) => network));
    const accepts = compareAccepts(parsed.challenge.accepts as unknown[], decision, termsOn, blockedOn);
    const termsMs = performance.now() - tTerms;
    // 合う offer が 1 つも無い時だけ下げ、違うのか比べていないのかを理由の語で分ける。terms_match が null の時は掲載が無く、判定も無い。
    // 網を名指しした時は、別の網の offer が合っても、名指しの網の答えにしない。
    const named = networkParsed.pickOpts.network ?? null;
    const judged = named && decision !== null ? acceptsForNetwork(accepts, named, out) : accepts;
    const said = withOfferVerdict(out, offersFit(judged, out)); // 空は not_checked
    // 読めなかった網の offer に「聞いて」と足す。もう「払わない」と言う offer と、網を名指しした問いには足さない。
    const unreadNets = named || out.recommendation === "BLOCK" ? [] : [...unreadOn].filter((n) => acceptsOn(accepts, n).some((a) => offerFit(a, out) !== "mismatch"));
    const unreadText = unreadNets.map((n) => ` ${unreadTwinText(n)}`).join("");
    const others = await otherMethodVerdicts(out, deps, { url, method: parsed.method, network: networkParsed.pickOpts.network }, (input) => getCheckSellerCached({ ...listDeps, captureUsageNetwork: undefined }, input));
    const innerTiming = formatPresignCheckTiming(cacheMs, cachePath, termsMs, cacheTiming.miss);
    const version = parsed.challenge.x402Version;
    const answer = {
      summary: presignSummary(accepts, out.recommendation, otherInputText({ url, method: out.method ?? null, listed: out.canonical_url }), others, parsed.method, out, named ? { network: named, note: out.other_network_delivery && !out.verified_terms ? out.other_network_delivery.note : unlistedDeliveryNote(out, acceptsOn(accepts, named), named) } : null) + unreadText,
      resource_url: url,
      resource_url_source: source,
      canonical_url: out.canonical_url,
      method: out.method,
      not_in_catalog: out.not_in_catalog,
      ...(out.network_unmatched === true ? { network_unmatched: true } : {}),
      ...(others.length > 0 ? { other_methods: others } : {}),
      recommendation: said.recommendation,
      listing_recommendation: said.listing_recommendation,
      reason_codes: said.reason_codes,
      ...(out.recommendation === "BLOCK" ? { reasons: out.reasons } : {}),
      truncated: out.truncated,
      next_action: withUnread(withLowerAmount((checkNextActionIsStructured(out.next_action) ? null : otherMethodBlockNext(others)) ?? presignNextActionAfterTermsCheck(judged, out.next_action, out.recommendation, out, named !== null)), unreadText),
      spending_halted: out.spending_halted,
      verified_terms: out.verified_terms,
      ...(out.other_network_delivery ? { other_network_delivery: { ...out.other_network_delivery, note: rereadTwinNote(out.other_network_delivery.note, out.other_network_delivery.network, ownOn.get(canonicalNetworkId(out.other_network_delivery.network))?.recommendation) } } : {}),
      verified_pay_to_by_network: out.verified_pay_to_by_network,
      x402_version: version === 1 || version === 2 ? version : null,
      accepts,
      matching_accepts: accepts.filter((a) => a.terms_match === true).map((a) => a.index),
      terms_note: accepts.some((a) => a.reason_codes.includes("payee_unverified_on_rail")) ? `${PRESIGN_TERMS_NOTE} ${PRESIGN_RAIL_NOTE}` : PRESIGN_TERMS_NOTE,
      evidence_age: out.evidence_age ?? null,
      record_url: out.record_url,
      diagnose_url: out.diagnose_url,
      check_url: checkUrlOf(url, parsed.method, networkParsed.pickOpts.network),
      rules_version: out.rules_version,
      as_of: out.as_of,
      alternatives: out.alternatives,
    };
    const body: Record<string, unknown> = withSanctionedOffer(answer, accepts, out.recommendation);
    const signStart = performance.now();
    return respond(request, 200, body, signStart, innerTiming);
  } catch (error) {
    logServerErrorSafe("presign", error);
    const signStart = performance.now();
    return respond(request, 503, { error: "temporarily_unavailable" }, signStart, "");
  }
}
