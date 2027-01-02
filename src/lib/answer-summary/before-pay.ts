// ============================================================
// 払う前の答えの先頭の要約（MCP check_x402_seller と、REST の check・decision?url=）。
// 入口: beforePaySummary。判定と規則は変えない。すでにある判定・記録・渡された 402 の条件だけから組み立てる。
//
// do の決まり（上から順）:
//   BLOCK・名簿の印・最新の支払いが失敗                               → do_not_pay
//   記録なし・判定なし・その網の掲載なし                              → ask_user（良い印でも悪い印でもない）
//   WARN                                                              → ask_user（合っていても人に聞く。受取先が違えば do_not_pay）
//   ALLOW で、比べる相手が無い                                        → ask_user（比べろと言うと、確かめていない listed_terms と比べて払う）
//   ALLOW で、4 つの条件が比べられない・その網で届いた購入が無い      → ask_user（offer_not_checked。違うとは言わない）
//   ALLOW で、額が高い・額を読めない網（Hedera・XRPL）                → ask_user
//   ALLOW で、条件が 4 つそろわない・資産が違う                       → compare_first
//   その網で確かめた受取先と違う受取先                                → do_not_pay
//   ALLOW で、網・受取先・資産・額の 4 つが記録と合う                 → pay
//   answer の出だし・do・next は同じ事を言う（tests/summary-do-table-1230.test.ts が全部の組で見る）。
//   どの場合も、上限・網・受取先のつもりの引数を使っていない答えは pay にしない。
// 条件の照合は presign と承認の口と同じ matchDeclaredPayTerms（規則を 2 か所に書かない）。
// ============================================================
import { twinSentence } from "@/lib/decision/network-terms";
import { SHARED_LISTING_OTHERS_NOTE } from "@/lib/decision/per-listing-settlement-public";
import { resourceId } from "@/lib/ids/canonical";
import { canonicalNetworkId, publicChainLabel } from "@/lib/observatory/chains";
import { isKnownUsdc6, matchDeclaredPayTerms, normalizeAccept, type TermsMismatchReason } from "../../../packages/sdk/src/terms-match";
import { payableAssetsOnNetwork } from "@/lib/find/payable-assets";
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { CLOSE_PATH_NEXT, isCloseListing, isTemplateListing, otherMethodNextStep, TEMPLATE_ANSWER, templateNext, type RelatedListing } from "@/lib/resolve/related-listings";
import { frontPageHost, hostRecordsUrl } from "@/lib/resolve/front-page";
import { matchOffer, readOffer } from "@/lib/api/terms-in-ledger-units";
import { amountText, amountUnreadable, ledgerAmountOf, offerAmountOf } from "./amount";
import { otherMethodAnswer, otherMethodCheckNext, type OtherMethodVerdict } from "./other-methods";
import { networkUnmatchedText, type NetworkUnmatchedInput } from "./network-unmatched";
import { deliveredNetworkOf } from "./delivered-network";
import { networkHasVerifiedPayee, offerFit, offerNotCheckedText, type OfferFit, type OfferRow } from "./offer-fit";
import { OFFER_NOT_CHECKED_NEXT, takesOfferReason } from "./offer-verdict";
import { othersText, type Others30d } from "./others";
import { PRESIGN_CALL_HOW, presignCall } from "./presign-call";
import { notDeliveredText, type NotDelivered } from "./attempts";
import { amountVsLastPrice, MONEY_BEFORE_PAYING, paidAttemptsText, testCountsText, UNJUDGED_ATTEMPT, unjudgedAttempts, type AnswerSummary, type SummaryAmountVs, type SummaryDo } from "./summary";
import { sameHostAllowNote, warnKindOf, warnKindText } from "./warn-kind";

/** 402 に書かれた条件。amount は 402 のままの綴り（資産の最小単位）。 */
export type SentTerms = { network?: string; pay_to?: string; asset?: string; amount?: string };

export type BeforePayInput = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  not_in_catalog: boolean;
  network_unmatched?: boolean;
  /** 答えた掲載の URL と method。欠けたキーの名前を読む decision の URL を作る。 */
  canonical_url?: string | null;
  method?: string | null;
  reason_codes: readonly string[];
  reasons: readonly { text: string; effect: string }[];
  delivery: { paid_attempts: number; delivered: number; settled_not_delivered: number; window_days: number; last_attempt_at?: string | null; not_delivered?: readonly NotDelivered[] } | null;
  evidence_age?: { last_delivered_at: string | null } | null;
  l1_purchases?: readonly { attempted_at: string | null; network: string | null }[];
  alternatives?: readonly unknown[];
  verified_terms: { pay_to: string; asset: string; amount: string; decimals: number; network: string; scheme: string; verified_at: string } | null;
  verified_pay_to_by_network: readonly { network: string; pay_to: string }[];
  pay_to_flags: readonly unknown[];
  related_listings?: readonly RelatedListing[];
  /** 掲載が無い URL の時だけ。同じホストの別の URL の掲載。 */
  same_host_listings?: readonly unknown[];
  /** 聞かれた網と違う網の、もっと新しい配達（network-terms.ts）。 */
  other_network_delivery?: { network_name: string; delivered_at: string; note: string };
  others_30d?: Others30d;
  /** 共有 payTo・価格の掲載。others_30d の代わりに record へそのまま載せる英語文。 */
  [SHARED_LISTING_OTHERS_NOTE]?: string;
  /** 掲載の受取先。条件の記録が無い時だけ渡す。 */
  facts?: Record<string, unknown>;
} & NetworkUnmatchedInput;

export type BeforePayOptions = {
  sent?: SentTerms;
  /** 上限・網・受取先のつもりで送られ、この答えが使わなかった引数があるか。 */
  unusedLimit?: boolean;
  /**
   * どの口の答えか。変わるのは next の文だけで、do は同じ。rest（GET /api/v1/check・decision?url=）は 402 の受取先・資産・額を
   * 受け取らないので「もう一度呼ぶ」と言わず、比べていない事と、払ってよい条件（402 が verified_terms と合う）を言う。
   */
  mouth?: "mcp" | "rest";
  /** 呼び手が聞いた URL と、答えた掲載。REST の next の 1 本と、クエリの違う掲載だと言うために使う。 */
  asked?: { url: string; method: string | null; listed: string | null };
  /** 聞かれた method の掲載が無い時の、同じ URL の別の method の判定。 */
  otherMethods?: readonly OtherMethodVerdict[];
};

const TERMS = ["network", "pay_to", "asset", "amount"] as const;
const HOLD = "Hold the payment and ask the person.";
/**
 * l2_example_mismatch の WARN: 欠けたキー無しで使えるかを呼び手が決める。名前は売り手の文字なので文に写さず、check の答え
 * （/mcp・/mcp/pay・REST）にも無い。だから、名前がある resources/{resource_id}/decision の URL をそのまま書く。
 */
function exampleKeysStep(input: BeforePayInput, sent: SentTerms): string {
  if (!input.reason_codes.includes("l2_example_mismatch")) return "";
  const network = knownNetwork(sent.network);
  const at =
    input.canonical_url && input.method
      ? ` at GET https://vet402.com/api/v1/resources/${resourceId(input.method, input.canonical_url)}/decision?role=payer${network ? `&network=${network}` : ""}`
      : " in the decision of this listing";
  return `Read facts.l2.missing_keys${at} and check that your agent can work without those keys. `;
}
/** 402 をまだ受け取っていない人の 1 手。 */
const GET_402 = "If you hold none, call the URL once without paying to get it.";
/** REST の ALLOW。402 をまだ比べていない時の次の 1 手。 */
const restCompare = (call: string): string =>
  `This answer has not compared the 402 you hold. ${GET_402} Pay only when its payTo, asset and network match verified_terms, its amount is the same or lower, and it is under your own limit. ` +
  `To have vet402 compare them: \`${call}\` ${PRESIGN_CALL_HOW} If they differ, do not pay.`;
const LIVE = "GET https://vet402.com/api/v1/diagnose reads the live 402. GET https://vet402.com/api/v1/find looks for a seller with a record.";
/** answer の出だしは do と同じ事を言う（判定の語は過去の購入の話なので、その後に置く）。1 行目だけ読む人が、判定の語を許可と読まないため。 */
const STOP_LEAD = "Do not pay.";
const HOLD_LEAD = "Hold this payment.";
const ASK_LEAD = "Ask the person first.";
/** ALLOW の時だけ。届いた事と、中身が正しい事は別。 */
export const NOT_TESTED = "The answer's correctness was not tested.";
const pastPurchases = (recommendation: string): string => `Past purchases: ${recommendation}.`;
const COMPARE_NONE = "vet402 has no terms on that network to compare the 402 with. A delivery on another network does not show what happens on it.";
const AFTER = "After paying, check the transaction with check_after_payment or POST https://vet402.com/api/v1/after-pay.";
/** 承認の頁は Base の USDC だけなので、その網の答えにだけ足す。 */
const PERSON_SIGNS = "To have a person sign it in their own wallet, use the payment approval tool at https://vet402.com/mcp.";
/**
 * safePay の既定の払い手は Base の USDC なので、その答えにだけ足す。無いと、エージェントは売り手の 402 に書かれた道具で払う
 * （2027-01-03）。fallback の既定は別の売り手へ払うことがあるので、この売り手だけに払う指定も言う。
 */
const CODE_PAYS =
  'To pay it from code with your own wallet, use safePay in the npm package @vet402/sdk. It compares the 402 with vet402\'s record again and signs at most one payment per call. With fallback: "off" it pays this seller or nobody. The guide: https://vet402.com/docs/safe-pay.md.';
const baseUsdc = (asset: string): boolean =>
  payableAssetsOnNetwork("eip155:8453").some((a) => a.symbol === "USDC" && a.ids.some((id) => id.toLowerCase() === asset.toLowerCase()));

function lastText(input: BeforePayInput): string {
  const vt = input.verified_terms;
  const other = input.other_network_delivery;
  if (!vt && other) return other.note;
  if (!vt) {
    // XRPL は、届いた購入があっても verified_terms が null（資産の発行者が台帳に無い）。「届いた記録が無い」とは言わない。
    const [at, on] = [input.evidence_age?.last_delivered_at, deliveredNetworkOf(input)];
    if (at && on) return `Its last delivered purchase was on ${publicChainLabel(on)} on ${at.slice(0, 10)}, and vet402 has no terms of it to compare a 402 with.`;
    return (input.delivery?.delivered ?? 0) > 0
      ? "vet402 has delivered purchases of this listing, and no terms of them to compare a 402 with."
      : "vet402 shows no delivered purchase of this listing now.";
  }
  const price = ledgerAmountOf(vt.network, vt.asset, vt.amount);
  if (other) return `Its last delivered purchase on ${publicChainLabel(vt.network)} was ${price ? `${amountText(price)} ` : ""}on ${vt.verified_at.slice(0, 10)}. A newer one was on ${other.network_name} on ${other.delivered_at.slice(0, 10)}.${twinSentence(other.note)}`;
  return `Its last delivered purchase here was ${price ? `${amountText(price)} ` : ""}on ${publicChainLabel(vt.network)} on ${vt.verified_at.slice(0, 10)}.`;
}

/** 同じ URL の、ほかの網の記録がある時だけ、その網を 1 つ言う。網を名指さずに聞かれた時は、その記録の読み方も言う（2 つの網の回数を 1 つに混ぜて答えた AI がいた・2027-01-03）。 */
function otherNetworkText(rows: BeforePayInput["related_listings"], sent: SentTerms): string {
  const other = rows?.find((r) => r.relation === "other_network" && r.network);
  if (!other) return "";
  const label = publicChainLabel(other.network!);
  const slug = label.toLowerCase();
  const name = !slug.includes(" ") && canonicalNetworkId(slug) === canonicalNetworkId(other.network!) ? slug : other.network!;
  return ` A separate record on ${label} is in related_listings.${sent.network ? "" : ` It is not in the numbers above. To read it, ask again with network ${name}.`}`;
}

/**
 * 判定の下にある、vet402 自身の試しの数。届いていない分は、お金が動いて使える答えが無かった数と、それ以外
 * （支払いを確かめていない・結果を決められない・vet402 側の原因）に分けて言う。全部を売り手の失敗と読ませないため。
 */
function strengthText(d: BeforePayInput["delivery"]): string {
  if (!d) return "";
  const { paid_attempts: n, delivered, settled_not_delivered: unusable, window_days: days } = d;
  const rest = unjudgedAttempts(n, delivered, unusable);
  if (n === 0) {
    const last = d.last_attempt_at ? ` Its last attempt of any kind, paid or not, was on ${d.last_attempt_at.slice(0, 10)}.` : "";
    return ` This record shows no paid attempt here in the last ${days} days.${last}`;
  }
  // 支払いが動いて使える答えが無かった試しがある時は、判定の数え方（売り手の側の失敗）の文を残す。
  const facts = rest > 0 && unusable === 0 && d.not_delivered?.length ? d.not_delivered : null;
  if (facts) return ` vet402 made ${paidAttemptsText(n)} here in the last ${days} days, and ${delivered} delivered. ${sentence(notDeliveredText(facts, n === 1))}`;
  if (n === 1) {
    const end = delivered === 1 ? "delivered" : unusable === 1 ? "settled without a usable response" : UNJUDGED_ATTEMPT;
    return ` Its one paid attempt here in the last ${days} days ${end}.`;
  }
  return (
    ` vet402 made ${n} paid attempts here in the last ${days} days, and ${delivered} delivered.` +
    (unusable > 0 ? ` ${unusable} settled without a usable response.` : "") +
    (rest > 0 ? ` ${rest} ${UNJUDGED_ATTEMPT}.` : "")
  );
}

const sentence = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

/** l1_stale の理由の文は、届いた購入が古い時と、試しが古いだけの時の両方で同じ。1 度も届いていない時は、後の方だと言う。 */
function staleText(input: BeforePayInput): string {
  const never = input.verified_terms === null && !input.evidence_age?.last_delivered_at && (input.delivery?.delivered ?? 0) === 0;
  return never && input.evidence_age && input.reason_codes.includes("l1_stale") ? " Here l1_stale means the last paid attempt is old." : "";
}

/** 代わりの売り手の探し方。候補が答えにある時はそこを、無い時は、頼まれた網で探す呼び出しを言う。 */
function anotherSeller(input: BeforePayInput, sent: SentTerms): string {
  if (input.alternatives?.length) return "alternatives lists other sellers with an ALLOW.";
  const network = knownNetwork(sent.network);
  const usdc = network && payableAssetsOnNetwork(network).some((a) => a.symbol === "USDC");
  return `Another seller: GET https://vet402.com/api/v1/find?q=<what you need>${usdc ? `&pay_network=${network}&pay_asset=USDC` : ""}`;
}

/** 文に写してよい網の id。呼び手の文字をそのまま写さない。 */
function knownNetwork(sent: string | undefined): string | null {
  const network = sent ? canonicalNetworkId(sent) : null;
  return network !== null && /^(?:eip155:\d{1,12}|solana:[1-9A-HJ-NP-Za-km-z]{32}|stellar:[a-z]{1,16}|xrpl:\d{1,6})$/.test(network) ? network : null;
}

/** 掲載の URL に、聞かれたクエリが無い時。試した時の入力は、この問いと同じとは限らない。 */
export function otherInputText(asked: BeforePayOptions["asked"]): string {
  if (!asked?.listed || !URL.canParse(asked.url) || !URL.canParse(asked.listed)) return "";
  const { search } = new URL(asked.url);
  return search !== "" && new URL(asked.listed).search !== search ? " Those purchases may have used other query values than yours." : "";
}

type Decided = { answer: string; do: SummaryDo; next: string };

const RECIPIENT_REASONS: readonly TermsMismatchReason[] = ["payee_mismatch", "payee_unverified_on_rail"];

/**
 * 受取先・資産・方式の食い違い。規則は SDK の物。SDK の額の比べ方は桁をそろえないので、額 0 を渡し、額の理由は使わない
 * （額は amountVs だけで比べる）。
 */
function mismatchOf(input: BeforePayInput, sent: SentTerms): TermsMismatchReason[] {
  const accept = normalizeAccept({
    scheme: input.verified_terms?.scheme ?? "exact",
    network: canonicalNetworkId(sent.network!),
    amount: "0",
    asset: sent.asset!,
    payTo: sent.pay_to!,
  });
  if (!accept) return ["evidence_unavailable"];
  const all = matchDeclaredPayTerms(input, accept, { network: accept.network }, true) ?? [];
  return all.filter((r) => r !== "price_above_declared" && r !== "price_unverified");
}

/** 渡された 402 の額と、最後に届いた購入の額。網が違う時は、両方が 6 桁の USDC の時だけ比べる。額 0 は比べない。 */
function amountVs(input: BeforePayInput, sent: SentTerms): SummaryAmountVs {
  const vt = input.verified_terms;
  if (!vt || !sent.network || !sent.asset || !sent.amount) return "not_compared";
  const [network, last] = [canonicalNetworkId(sent.network), canonicalNetworkId(vt.network)];
  if (network !== last && !(isKnownUsdc6(network, sent.asset) && isKnownUsdc6(last, vt.asset))) return "not_compared";
  const offer = offerAmountOf(network, sent.asset, sent.amount);
  return offer?.units === 0n ? "not_compared" : amountVsLastPrice(offer, ledgerAmountOf(last, vt.asset, vt.amount));
}

/** 資産がアドレスでなく、最後に届いた購入と同じ記号（USDC など）で渡された時の、その記号。同じ網の時だけ。 */
function assetSentByName(vt: NonNullable<BeforePayInput["verified_terms"]>, sent: SentTerms): string | null {
  if (!sent.asset || canonicalNetworkId(sent.network!) !== canonicalNetworkId(vt.network)) return null;
  const symbol = ledgerAmountOf(canonicalNetworkId(vt.network), vt.asset, vt.amount)?.symbol;
  return symbol !== undefined && sent.asset.toLowerCase() === symbol.toLowerCase() ? symbol : null;
}

/** 網と受取先だけが渡された時も、その網で確かめた受取先が別にあれば止める。その網の受取先を 1 つも知らない時は、違うと言えない。 */
function recipientUnseen(input: BeforePayInput, sent: SentTerms): boolean {
  if (!sent.network || !sent.pay_to || !networkHasVerifiedPayee(sent.network, input)) return false;
  const net = canonicalNetworkId(sent.network);
  const same = (a: string, b: string) => (/^0x/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
  return !input.verified_pay_to_by_network.some((v) => canonicalNetworkId(v.network) === net && same(v.pay_to, sent.pay_to!));
}

/**
 * 渡された条件を、照合の理由の語に直す。null は、条件が足りず比べていない時。
 * 網と受取先だけでも、その網の受取先が記録に無い事は分かる（XRPL の受取先は、届いていても載らないので言わない）。
 */
function sentOfferRow(input: BeforePayInput, sent: SentTerms): OfferRow | null {
  if (!sent.network || !sent.pay_to) return null;
  const [network, asset] = [canonicalNetworkId(sent.network), sent.asset ?? null];
  const unknownRail = input.verified_pay_to_by_network.length > 0 && !network.startsWith("xrpl:") && !networkHasVerifiedPayee(network, input);
  if (recipientUnseen(input, sent)) return { network, asset, reason_codes: ["payee_unverified_on_rail"] };
  // 額が無い・読めない時も、受取先は presign・batch と同じに比べる。
  const codes = matchOffer(input, readOffer({ scheme: input.verified_terms?.scheme ?? "exact", network, amount: sent.amount, asset: sent.asset, payTo: sent.pay_to })) ?? [];
  if (TERMS.some((k) => !sent[k]) && !codes.includes("payee_mismatch")) return unknownRail ? { network, asset, reason_codes: ["payee_unverified_on_rail"] } : null;
  return { network, asset, reason_codes: codes };
}

/** 渡された条件が記録と合うか（presign・batch と同じ 3 つの分け方）。null は、条件が足りず比べていない時。 */
export function sentOfferFit(input: BeforePayInput, sent: SentTerms): OfferFit | null {
  const row = sentOfferRow(input, sent);
  return row && offerFit(row, input);
}

function decide(input: BeforePayInput, sent: SentTerms, opts: BeforePayOptions, vs: SummaryAmountVs): Decided {
  // 数は、この掲載で買った網を全部合わせた物。
  const strength = strengthText(input.delivery) + (input.other_network_delivery && input.delivery && input.delivery.paid_attempts > 0 ? " Those counts add up the networks vet402 paid on." : "");
  if (input.pay_to_flags.length > 0) {
    return { answer: `${STOP_LEAD} A recipient on this answer matches an entry of a published sanctions list.`, do: "do_not_pay", next: "Do not pay this URL. pay_to_flags names the entry and its source." };
  }
  if (input.recommendation === "BLOCK") {
    return { answer: `${STOP_LEAD} vet402 says BLOCK. ${lastText(input)}${strength}`, do: "do_not_pay", next: "Do not pay this URL on the current record. reasons says why, and alternatives lists other sellers when vet402 has some." };
  }
  // BLOCK より後に見る。名簿で止めた相手は、記録が無くても recommendation が BLOCK で、not_in_catalog は true のまま。
  if (input.not_in_catalog) {
    const otherMethod = otherMethodNextStep(input.related_listings);
    const others = opts.otherMethods ?? [];
    if (others.length > 0) return { answer: otherMethodAnswer(others, ASK_LEAD, opts.asked?.method ?? null), do: "ask_user", next: otherMethodCheckNext(others, NO_RECORD_STEP) };
    // ホストの入口のページ。同じホストの掲載がある時は、URL の記録ではなく、どの経路を見るかを言う。
    const front = (input.same_host_listings?.length ?? 0) > 0 || input.related_listings?.some((l) => l.relation === "same_host") ? frontPageHost(opts.asked?.url ?? "") : null;
    if (front !== null) {
      return {
        answer: `${ASK_LEAD} This is the front page of a host, and vet402 keeps its records per paid URL. It has records of other URLs on this host.`,
        do: "ask_user",
        next: `Check the URL of the one route you would pay. ${hostRecordsUrl(front)} shows what happened when vet402 paid routes on this host.`,
      };
    }
    const close = otherMethod === null && input.related_listings?.[0] && isCloseListing(input.related_listings[0]) ? CLOSE_PATH_NEXT : null;
    const template = otherMethod === null && input.related_listings?.[0] && isTemplateListing(input.related_listings[0]);
    return { answer: `${ASK_LEAD} vet402 has no record of this URL, so it cannot say whether it delivers.${template ? ` ${TEMPLATE_ANSWER}` : ""}`, do: "ask_user", next: `${template ? `${templateNext(input.related_listings![0]!)} ` : ""}${close ? `${close} ` : ""}${NO_RECORD_STEP} ${otherMethod ?? LIVE}` };
  }
  if (input.recommendation === null) {
    // 届いた購入か、別の網の BLOCK が同じ答えの中にある時は、それを言う。
    const known = networkUnmatchedText(input, sent.network);
    if (known) return { answer: `${ASK_LEAD} ${known.answer}`, do: "ask_user", next: known.next };
    return input.network_unmatched
      ? { answer: `${ASK_LEAD} vet402 has no active listing of this URL on the network you named.`, do: "ask_user", next: `${NO_RECORD_STEP} same_resource_listings shows the networks this URL is listed on.` }
      : { answer: `${ASK_LEAD} vet402 has no verdict for this URL now.`, do: "ask_user", next: `${NO_RECORD_STEP} ${LIVE}` };
  }
  if (recipientUnseen(input, sent)) {
    return {
      answer: `Do not pay this offer. vet402 shows no delivered purchase to the pay_to you sent on that network. ${pastPurchases(input.recommendation)}`,
      do: "do_not_pay",
      next: "Do not pay this offer. verified_pay_to_by_network lists the recipients vet402 paid and saw content come back from.",
    };
  }
  // 記録の判定は ALLOW で、聞かれた網で届いていない事だけで WARN になった答えは、ALLOW と同じ順で offer の食い違いを言う。
  const networkCapped = input.recommendation === "WARN" && input.verified_terms === null && takesOfferReason(input);
  const verdictWords = networkCapped ? "vet402 says WARN." : pastPurchases("ALLOW");
  if (input.recommendation === "WARN" && !networkCapped) {
    if (input.reason_codes.includes("l1_latest_failed")) {
      return { answer: `${STOP_LEAD} vet402 says WARN. Its latest paid call to this seller failed. ${lastText(input)}${strength}`, do: "do_not_pay", next: "Do not pay until a newer delivery is on record, or pick another seller." };
    }
    const keysStep = exampleKeysStep(input, sent);
    const kind = warnKindOf(input);
    const why = warnKindText(kind, input);
    // untested の 1 文は「届いた購入が無い」「試しが無い」を兼ねる。同じ事を 3 回言わない。
    const facts = `${kind === "untested" ? why : `${why ? `${why} ` : ""}${lastText(input)}${strength}`}${sameHostAllowNote(input.related_listings)}`;
    if (input.verified_terms === null) {
      return {
        answer: `${ASK_LEAD} vet402 says WARN. ${facts}`,
        do: "ask_user",
        next: `${HOLD} reasons says why.${staleText(input)} ${keysStep}${anotherSeller(input, sent)}`,
      };
    }
    return {
      answer: `${HOLD_LEAD} vet402 says WARN. ${facts}`,
      do: "ask_user",
      next: `Treat this as uncertain. reasons says why. ${keysStep}${HOLD} ${anotherSeller(input, sent)}`,
    };
  }
  // 聞かれた網の条件が無い時は、その事を判定の語より先に言う。
  const noneHere = input.verified_terms === null && input.other_network_delivery !== undefined;
  const rest = `${strength} ${NOT_TESTED}${otherInputText(opts.asked)}${otherNetworkText(input.related_listings, sent)}`;
  const allow = `${verdictWords} ${lastText(input)}${rest}`;
  const row = sentOfferRow(input, sent);
  if (row && offerFit(row, input) === "not_checked") return { answer: `${offerNotCheckedText([row], input)} ${allow}`, do: "ask_user", next: OFFER_NOT_CHECKED_NEXT };
  if (input.verified_terms === null && row?.reason_codes.includes("payee_mismatch")) {
    return { answer: `Do not pay this offer. The pay_to you sent is not the recipient listed for this URL. ${allow}`, do: "do_not_pay", next: "Do not pay this offer. Its recipient is not the one in the listing vet402 has for this URL." };
  }
  if (input.verified_terms === null) {
    return { answer: `${ASK_LEAD} ${noneHere ? `${lastText(input)} ${verdictWords}${rest}` : allow}`, do: "ask_user", next: noneHere ? `${COMPARE_NONE} ${HOLD}${networkCapped ? ` ${anotherSeller(input, sent)}` : ""}` : `There are no terms on record to compare the 402 with. ${HOLD}` };
  }
  if (amountUnreadable(sent.network) || amountUnreadable(input.verified_terms.network)) {
    return { answer: `${HOLD_LEAD} ${allow}`, do: "ask_user", next: `The amount of a 402 on Hedera or XRPL cannot be compared with this record. ${HOLD}` };
  }
  const missing = TERMS.filter((k) => !sent[k]);
  if (missing.length > 0) {
    return {
      answer: `Compare the 402 first. ${allow}`,
      do: "compare_first",
      next:
        opts.mouth === "rest"
          ? restCompare(presignCall({ url: opts.asked?.url, method: opts.asked?.method, network: canonicalNetworkId(sent.network ?? input.verified_terms.network), asked: sent.network !== undefined }))
          : `Compare the payTo, asset, amount and network of the 402 you hold with verified_terms (a lower amount passes), or call again with ${missing.join(", ")} from that 402. ${GET_402}`,
    };
  }
  const why = mismatchOf(input, sent);
  if (why.some((r) => RECIPIENT_REASONS.includes(r))) {
    return { answer: `Do not pay this offer. The pay_to you sent is not the recipient vet402 paid. ${allow}`, do: "do_not_pay", next: "Do not pay this offer. Its recipient is not in the record vet402 has for this listing." };
  }
  if (vs === "higher") {
    return { answer: `${HOLD_LEAD} The amount you sent is higher. ${allow}`, do: "ask_user", next: `The recipient matches and the price went up. ${HOLD}` };
  }
  if (why.length > 0 || vs === "not_compared") {
    const named = assetSentByName(input.verified_terms, sent);
    if (named !== null) {
      const again = "Call again with the asset address written in the 402 you hold. verified_terms.asset is the one vet402 paid with. If they differ, do not pay.";
      return amountVs(input, { ...sent, asset: input.verified_terms.asset }) === "higher"
        ? { answer: `${HOLD_LEAD} You sent the asset by name. Read as the ${named} of the last delivered purchase, the amount is higher. ${allow}`, do: "ask_user", next: `${HOLD} ${again}` }
        : { answer: `Compare the 402 first. You sent the asset by name, and any token can carry a name. ${allow}`, do: "compare_first", next: again };
    }
    return { answer: `Compare the 402 first. The asset you sent is not the asset of its last delivered purchase. ${allow}`, do: "compare_first", next: "Compare the asset and amount of the 402 you hold with verified_terms. If they differ, do not pay." };
  }
  if (opts.unusedLimit === true) return { answer: `Compare the price with your own limit first. ${allow}`, do: "compare_first", next: "Apply your own limit to the 402 you hold." };
  const match =
    canonicalNetworkId(sent.network!) === canonicalNetworkId(input.verified_terms.network)
      ? "The network, pay_to and asset you sent match this record"
      : "vet402 has a delivered purchase to this pay_to on the network you sent";
  return { answer: `${match}, and the amount is ${vs === "lower" ? "lower" : "the same"}. ${allow}`, do: "pay", next: `Pay this one offer, under your own limit, if the terms you sent are from the 402 the seller returned to you. Terms copied from find_x402_sellers or verified_terms are those of a past purchase.${canonicalNetworkId(sent.network!) === "eip155:8453" ? `${baseUsdc(sent.asset!) ? ` ${CODE_PAYS}` : ""} ${PERSON_SIGNS}` : ""} ${AFTER}` };
}

export function beforePaySummary(input: BeforePayInput, opts: BeforePayOptions = {}): AnswerSummary {
  const sent = opts.sent ?? {};
  const vs = amountVs(input, sent);
  const d = decide(input, sent, opts, vs);
  const kind = warnKindOf(input);
  const vt = input.verified_terms;
  const known = knownNetwork(sent.network);
  const offer = known ? offerAmountOf(known, sent.asset ?? null, sent.amount ?? null) : null;
  const last = vt ? ledgerAmountOf(vt.network, vt.asset, vt.amount) : null;
  const c = input.delivery;
  return {
    answer: d.answer,
    do: d.do,
    next: d.next,
    ...(kind ? { warn_kind: kind } : {}),
    // 402 の条件を 1 つも渡されていない答えに、まだ無い支払いの欄は出さない。
    ...(sent.pay_to || sent.asset || sent.amount
      ? {
          money: {
            about: MONEY_BEFORE_PAYING,
            moved: "not_checked" as const,
            amount: offer ? amountText(offer) : null,
            network: known,
            to: sent.pay_to ?? null,
            at: null,
            amount_vs_last_price: vs,
          },
        }
      : {}),
    record: {
      last_price: last ? amountText(last) : null,
      last_paid_to: vt?.pay_to ?? null,
      // 条件を出せない網（XRPL など）の配達も、時刻は出す。別の網の配達は other_network_delivery が言う。
      last_delivered_at: vt?.verified_at ?? (input.other_network_delivery ? null : (input.evidence_age?.last_delivered_at ?? null)),
      // REST の答えは、同じ数を answer と delivery が言う。
      ...(opts.mouth === "rest"
        ? {}
        : {
            tests: c
              ? `vet402's own past purchases of this listing in ${c.window_days} days: ${testCountsText(c.paid_attempts, c.delivered, c.settled_not_delivered)}`
              : "no purchase by vet402 on record for this answer",
          }),
      ...(input[SHARED_LISTING_OTHERS_NOTE]
        ? { others_30d: input[SHARED_LISTING_OTHERS_NOTE] }
        : input.others_30d
          ? { others_30d: othersText(input.others_30d) }
          : {}),
    },
  };
}
