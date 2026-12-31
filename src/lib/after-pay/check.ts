// 払う側の「後」: 自分の財布で払った x402 の支払いが、届いたか・払い先は合っていたかを後から確かめる。
// 署名も送金もしない。チェーンは payment-proof の読み手、掲載は x402_endpoints（同じ URL・method の全部の行と、
// 各行の raw_accepts の全部の payTo）、届いたかは delivery 欄（sellers.json と同じ行・掲載中の行だけ）。
// 判定（src/lib/decision/）は呼ばない。ここで返すのは事実の突き合わせと、売り手へ送れる英語の要約だけ。
import { amountText, tokenAmountOf } from "@/lib/answer-summary/amount";
import type { PaymentProof } from "@/lib/payment-proof/handle";
import type { EndpointRef } from "@/lib/resolve/lookup";
import type { BazaarDeliveryField } from "@/lib/delivery/bazaar-field";
import { publicChainLabel, toCaip2 } from "@/lib/observatory/chains";
import { unjudgedAttempts, type AfterPaymentSummary, type NullReason } from "@/lib/answer-summary/summary";
import { shownSellerUrl } from "@/lib/short-url/seller-url";
import type { AsksNow, AsksNowQuery } from "./live-402";
import { afterPaySummary, nullReasonsOf, type LastDelivered, type Looked, type SummaryContext } from "./summary";

export const AFTER_PAY_TYPE = "after_pay.v1";
export const AFTER_PAY_DOCS = "https://vet402.com/docs/api";
export const AFTER_PAY_WINDOW_DAYS = 30;
/** 応答に並べる宣言の上限（大きな掲載で応答が膨らまないように）。照合は全部に当てる。 */
export const AFTER_PAY_DECLARED_SHOWN = 20;

export type AfterPayInput = {
  network: string;
  transaction: string;
  /** 払った財布。渡すとその財布から出た送金だけを読む。 */
  payer: string | null;
  /** 払った URL。無ければ tx の索引、次に受取先の掲載から探す。 */
  url: string | null;
  method: string | null;
};

/** 掲載が宣言した 1 つの受取先（accepts[] の 1 要素、または行の payee_id）。network は CAIP-2。 */
export type DeclaredAccept = { network: string; pay_to: string; asset: string | null };

/** 掲載の 1 行（チェーンごとに別の行がある）と、その行の accepts[] 全部。 */
export type AfterPayCandidate = { ref: EndpointRef; accepts: DeclaredAccept[] };

export type AfterPayListing = {
  url: string;
  method: string;
  /** 照合に当たった宣言（match のとき）。それ以外は行の代表 payee_id。 */
  declared_pay_to: string | null;
  catalog_status: EndpointRef["catalog_status"];
  /** url = 呼び手の URL / settlement_index = tx の索引 / payee_index = 受取先を掲げる掲載 */
  matched_by: "url" | "settlement_index" | "payee_index";
};

/**
 * payee_match_asset_unverified: 払ったチェーンの受取先は宣言のどれかと合うが、資産が宣言と違う（表記の違いを含む）。
 * 売り手を誤って責めないため、返金の根拠にも英語の返金の要約の Request にも入れない（2026-12-08 確認役の指示）。
 * past_payee_match: 今の掲載が示す受取先とは違うが、vet402 自身がこの出品へ同じ網で払い、着金を確かめた受取先と合う。返金の根拠にしない。
 */
export type AfterPayPayeeStatus =
  | "match"
  | "payee_match_asset_unverified"
  | "past_payee_match"
  | "mismatch"
  | "no_listing"
  | "no_declaration"
  | "not_checked";
export type AfterPayDeliveryStatus =
  | "delivered"
  | "not_delivered"
  | "mixed"
  | "no_settled_record"
  | "no_record_in_active_listings"
  | "not_checked";

export type AfterPayGround =
  | "payment_not_found"
  | "payment_failed"
  | "unsupported_network"
  | "payer_not_in_transaction"
  | "paid_to_not_declared_pay_to"
  | "seller_not_delivering_in_vet402_record"
  | "seller_mixed_delivery_in_vet402_record";

export type AfterPayResult = {
  /** 最初に読む所: お金は動いたか、次に何をするか（answer-summary と同じ形）。 */
  summary: AfterPaymentSummary;
  type: typeof AFTER_PAY_TYPE;
  payment: PaymentProof;
  payee: {
    /** 件数の欄が何を数えた物か。件数より先に置く。 */
    about: string;
    status: AfterPayPayeeStatus;
    paid_to: string | null;
    listing: AfterPayListing | null;
    /** 照合に当てた掲載の行数（同じ URL・method のチェーンごとの行）。 */
    listings_checked: number;
    /** 照合に当てた宣言（network:payTo、重複なし、先頭 AFTER_PAY_DECLARED_SHOWN 件）。 */
    declared_pay_tos: string[];
    declared_pay_tos_total: number;
    /** 宣言のうち、払ったチェーンの物だけ（先頭 AFTER_PAY_DECLARED_SHOWN 件）。 */
    declared_pay_tos_on_paid_network: string[];
    /** 受取先を掲げる掲載の件数（payee_index のとき）。 */
    listings_declaring_paid_to: number | null;
    /** この受取先へ vet402 自身が払い、着金を確かめた記録（past_payee_match のとき）。 */
    past_payments: { settled_payments: number; last_settled_at: string | null } | null;
    /** mismatch の時だけ: 払った先を先頭の受取先に掲げる、今の掲載のホスト。無い時と読んでいない時は null（理由は null_reasons）。 */
    paid_to_listed_on: PayToHosts | null;
    /** url で引いた掲載が払った先を掲げていない時だけ: その URL の 402 が今出している条件。 */
    asks_now: AsksNow | null;
  };
  delivery: {
    /** この欄が誰の、どの購入の話か。status より先に置く。 */
    about: string;
    status: AfterPayDeliveryStatus;
    window_days: number;
    /** 行を選んだ網（払ったチェーン）。件数がこの網だけのものかは counts_scope で読む。 */
    network: string | null;
    /** paid_chain = 件数は払ったチェーンの購入だけ / all_chains = この掲載への購入でチェーンを問わない / null = 件数なし */
    counts_scope: "paid_chain" | "all_chains" | null;
    /** 件数に入っている購入の網（直近 30 日）。 */
    purchase_networks: string[];
    paid_attempts_30d: number | null;
    delivered_30d: number | null;
    settled_not_delivered_30d: number | null;
    delivery_rate_band_30d: string | null;
    last_delivered_at_30d: string | null;
    record_url: string | null;
    note: string | null;
  };
  refund_basis: {
    /** grounds が空の時の意味。vet402 自身の購入なら、売り手へ送らないと言う。 */
    about: string;
    grounds: AfterPayGround[];
    /** 売り手へそのまま送れる英語の要約。vet402 自身の購入なら、呼び手が送る文は無いので null。 */
    summary: string | null;
  };
  /** null の欄ごとに、無かったのか、見ていないのか。 */
  null_reasons: Record<string, NullReason>;
  as_of: string;
  documentation: string;
};

/** delivery 欄の 1 行と、その行の窓の中の購入の網（件数はこの網の全部をまたぐ）。 */
export type AfterPayDeliveryRecord = { field: BazaarDeliveryField; purchase_networks: string[] };

/** この取引が vet402 自身の公開の購入である時の、その購入。 */
export type OwnPurchase = { endpoint_id: string; payer: string | null; attempted_at: string; delivered: boolean; method?: string | null; url?: string | null };

export type AfterPayDeliveryQuery = { url: string; method: string; network: string; endpointId: string | null };

/** vet402 自身の購入で着金を確かめた受取先（掲載の行 × 受取先）。 */
export type PastPayee = { endpoint_id: string; pay_to: string; settled_payments: number; last_settled_at: string | null };

const PAYEE_ABOUT =
  "Compares who you paid with the vet402 catalog. listings_checked counts catalog rows, declared_pay_tos_total counts the recipients those rows name, and past_payments are purchases vet402 made with its own money.";

/** 1 件だけ単数。 */
const counted = (n: number | null, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** 同じ受取先を掲げる今の掲載のホスト。1 つの住所を複数の売り手が使う事はあるので、名前だけを言い、良し悪しは言わない。 */
export type PayToHosts = { hosts: string[]; more_hosts: boolean };

/** 読んだ支払い。several_transfers は同じ宛先への送金が 2 本以上ある印で、答えの payment には載せない。 */
export type PaymentRead = PaymentProof & { several_transfers?: true; transfer_unread?: true };

/** 混んでいて読めなかった、など、待てば読める読みの失敗。答え全体を捨てず、その欄だけ「読めなかった」にする。 */
export class AfterPayReadUnfinished extends Error {}

export type AfterPayDeps = {
  proof: (input: { network: string; transaction: string; payer: string | null }) => Promise<PaymentRead>;
  /** 呼び手の URL の全部の行（method が null なら GET と POST の両方）。 */
  listingsByUrl: (url: string, method: string | null) => Promise<AfterPayCandidate[]>;
  /** tx の索引（settlements）が結びつけた掲載と、同じ URL・method の全部の行。 */
  listingsByTx: (tx: string) => Promise<AfterPayCandidate[]>;
  /** payee_id（chain:address）を受取先に掲げる行。 */
  listingsByPayee: (payeeId: string) => Promise<AfterPayCandidate[]>;
  /** vet402 の有料購入の記録（直近 30 日・掲載中の行だけ）を、払ったチェーンで絞って読む。 */
  delivery: (q: AfterPayDeliveryQuery) => Promise<AfterPayDeliveryRecord | null>;
  /** 掲載の行（observatory_id）と網を渡し、vet402 の公開してよい購入で着金を確かめた受取先を読む。 */
  pastPayees?: (q: { endpointIds: string[]; network: string }) => Promise<PastPayee[]>;
  /**
   * payee_id（chain:address）を先頭の受取先に掲げる今の掲載のホスト。無ければ null。
   * 402 の 2 番目より後の受取先は索引が無く、この読みでは見つからない（2026-12-28 の実測で、掲載中の受取先の 16%）。
   */
  payToHosts?: (payeeId: string) => Promise<PayToHosts | null>;
  /** 掲載の URL の今の 402 を 1 回読む。渡すのは掲載の行の URL で、呼び手の URL ではない。 */
  asksNow?: (q: AsksNowQuery) => Promise<AsksNow | null>;
  /** 要約の record: vet402 自身が同じ網でこの出品へ払い、届いた最後の購入。 */
  lastDelivered?: (q: { endpointIds: string[]; network: string }) => Promise<LastDelivered | null>;
  /** 網と取引から、vet402 自身の公開の購入を 1 行引く。公開の行が無ければ null（理由は区別しない）。 */
  ownPurchase?: (q: { network: string; tx: string }) => Promise<OwnPurchase | null>;
  /** vet402 自身の購入でも英語の要約を返す（refund-basis は、その購入の事実を 1 枚の文にする口なので使う）。 */
  ownSummaryToo?: true;
  /** 取引が入ったブロックの時刻（ISO 8601 UTC）。その網で読めなければ null。 */
  paidAt?: (payment: PaymentProof) => Promise<Looked<string>>;
  /** 始めてからこの時間が過ぎた読みは待たない。省略時は待ち続ける。 */
  budgetMs?: number;
  now?: () => Date;
};

/** payee_id = `${network}:${address}`。アドレスに `:` は入らないので最後の `:` で切る。 */
export function splitPartyId(id: string): { network: string; address: string } | null {
  const at = id.lastIndexOf(":");
  if (at <= 0 || at === id.length - 1) return null;
  return { network: id.slice(0, at), address: id.slice(at + 1) };
}

/** CAIP-2 に寄せる（base → eip155:8453 など）。Solana の genesis は大文字小文字を保つ。比べるときは sameNetwork。 */
export function caipOf(network: string): string {
  return toCaip2(network) ?? network;
}

export function sameNetwork(a: string, b: string): boolean {
  return caipOf(a).toLowerCase() === caipOf(b).toLowerCase();
}

function isEvm(network: string): boolean {
  return network.startsWith("eip155:");
}

function sameAddress(network: string, a: string, b: string): boolean {
  return isEvm(network) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function partyIdOf(network: string, address: string): string {
  return `${network}:${isEvm(network) ? address.toLowerCase() : address}`;
}

/** accepts[] の 1 要素を宣言に直す。network・payTo が読めないものは捨てる。 */
export function declaredFromAccept(raw: unknown): DeclaredAccept | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const network = typeof rec.network === "string" && rec.network.trim() ? caipOf(rec.network.trim()) : null;
  const payTo = typeof rec.payTo === "string" && rec.payTo.trim() ? rec.payTo.trim() : null;
  if (!network || !payTo) return null;
  const asset = typeof rec.asset === "string" && rec.asset.trim() ? rec.asset.trim() : null;
  return { network, pay_to: isEvm(network) ? payTo.toLowerCase() : payTo, asset };
}

/** 行の宣言の全部: accepts[] と、行の payee_id（accepts[0] の代表）。重複は 1 つに。 */
export function declaredOf(candidate: AfterPayCandidate): DeclaredAccept[] {
  const out: DeclaredAccept[] = [...candidate.accepts];
  const pid = candidate.ref.payee_id ? splitPartyId(candidate.ref.payee_id) : null;
  if (pid) {
    const network = caipOf(pid.network);
    const known = out.some((d) => sameNetwork(d.network, network) && sameAddress(network, d.pay_to, pid.address));
    if (!known) out.push({ network, pay_to: isEvm(network) ? pid.address.toLowerCase() : pid.address, asset: null });
  }
  return out;
}

/**
 * 払ったチェーン・受取先・資産が宣言に当たるか。
 *   full      チェーン・受取先が合い、資産も合う（どちらかに資産の値が無ければ比べない）
 *   recipient チェーン・受取先は合うが、資産が宣言と違う（表記の違いを含む）
 *   null      チェーンか受取先が合わない
 */
export function acceptMatch(payment: PaymentProof, d: DeclaredAccept): "full" | "recipient" | null {
  if (!payment.to) return null;
  const net = caipOf(payment.network);
  if (!sameNetwork(d.network, net)) return null;
  if (!sameAddress(net, d.pay_to, payment.to)) return null;
  if (d.asset && payment.asset) {
    const same = isEvm(net) ? d.asset.toLowerCase() === payment.asset.toLowerCase() : d.asset === payment.asset;
    return same ? "full" : "recipient";
  }
  return "full";
}

export function acceptMatches(payment: PaymentProof, d: DeclaredAccept): boolean {
  return acceptMatch(payment, d) === "full";
}

function listingOf(c: AfterPayCandidate, matchedBy: AfterPayListing["matched_by"], hit: DeclaredAccept | null): AfterPayListing {
  return {
    url: c.ref.canonical_url,
    method: c.ref.method,
    declared_pay_to: hit ? partyIdOf(hit.network, hit.pay_to) : c.ref.payee_id,
    catalog_status: c.ref.catalog_status,
    matched_by: matchedBy,
  };
}

/** delivery の件数は vet402 の過去の購入で、呼び手の要求の結果ではない。その 1 文。 */
function deliveryAbout(scope: "paid_chain" | "all_chains" | null, network: string | null): string {
  const where = scope === "paid_chain" && network ? ` on ${publicChainLabel(network)}` : scope === "all_chains" ? " on any chain" : "";
  return `vet402's own past purchases of this listing${where}. ${UNANSWERED}`;
}
const UNANSWERED = "It does not say whether the request behind this transaction was answered.";

function ownDeliveryAbout(about: string, delivered: boolean): string {
  return about.replace(UNANSWERED, `This transaction is one of vet402's own purchases, and ${delivered ? "content came back for it" : "vet402 does not count it as delivered"}.`);
}

const UNFINISHED: unique symbol = Symbol("unfinished");

/** until（時刻）までに終わらなければ UNFINISHED。until が null なら待つ。 */
async function within<T>(work: Promise<T>, until: number | null): Promise<T | typeof UNFINISHED> {
  if (until === null) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof UNFINISHED>((resolve) => {
    timer = setTimeout(() => resolve(UNFINISHED), Math.max(0, until - Date.now()));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function emptyDelivery(status: AfterPayDeliveryStatus, network: string | null, note: string | null): AfterPayResult["delivery"] {
  return {
    about: deliveryAbout(null, network),
    status,
    window_days: AFTER_PAY_WINDOW_DAYS,
    network,
    counts_scope: null,
    purchase_networks: [],
    paid_attempts_30d: null,
    delivered_30d: null,
    settled_not_delivered_30d: null,
    delivery_rate_band_30d: null,
    last_delivered_at_30d: null,
    record_url: null,
    note,
  };
}

export function deliveryStatusOf(field: BazaarDeliveryField): AfterPayDeliveryStatus {
  const delivered = field.delivered30d;
  const missed = field.settledNotDelivered30d;
  if (delivered > 0 && missed > 0) return "mixed";
  if (delivered > 0) return "delivered";
  if (missed > 0) return "not_delivered";
  return "no_settled_record";
}

type Compared = {
  status: AfterPayPayeeStatus;
  matched: { candidate: AfterPayCandidate; accept: DeclaredAccept } | null;
  matchedCandidates: AfterPayCandidate[];
  declared: string[];
};

function compareAll(payment: PaymentProof, candidates: AfterPayCandidate[]): Compared {
  const declared: string[] = [];
  let first: Compared["matched"] = null;
  const matchedCandidates: AfterPayCandidate[] = [];
  let recipientOnly: Compared["matched"] = null;
  const recipientCandidates: AfterPayCandidate[] = [];
  for (const c of candidates) {
    let hitHere: DeclaredAccept | null = null;
    let recipientHere: DeclaredAccept | null = null;
    for (const d of declaredOf(c)) {
      const id = partyIdOf(d.network, d.pay_to);
      if (!declared.includes(id)) declared.push(id);
      const m = acceptMatch(payment, d);
      if (!hitHere && m === "full") hitHere = d;
      if (!recipientHere && m === "recipient") recipientHere = d;
    }
    if (hitHere) {
      matchedCandidates.push(c);
      if (!first) first = { candidate: c, accept: hitHere };
    } else if (recipientHere) {
      recipientCandidates.push(c);
      if (!recipientOnly) recipientOnly = { candidate: c, accept: recipientHere };
    }
  }
  if (first) return { status: "match", matched: first, matchedCandidates, declared };
  // 受取先は合い資産だけが違う: mismatch にしない（返金の根拠にしない）。届いたかはその行で読む。
  if (recipientOnly) {
    return { status: "payee_match_asset_unverified", matched: recipientOnly, matchedCandidates: recipientCandidates, declared };
  }
  return { status: declared.length === 0 ? "no_declaration" : "mismatch", matched: null, matchedCandidates, declared };
}

/** 払った先が、vet402 自身の購入で着金を確かめた受取先か。同じ受取先の行が複数なら新しい方。 */
async function pastPayeeOf(payment: PaymentProof, candidates: AfterPayCandidate[], deps: AfterPayDeps): Promise<PastPayee | null> {
  const to = payment.to;
  if (!to || !deps.pastPayees) return null;
  const network = caipOf(payment.network);
  const endpointIds = [...new Set(candidates.map((c) => c.ref.observatory_id).filter((id) => id !== null))];
  const hits = (await deps.pastPayees({ endpointIds, network })).filter(
    (p) => endpointIds.includes(p.endpoint_id) && sameAddress(network, p.pay_to, to),
  );
  hits.sort(
    (a, b) =>
      (b.last_settled_at ?? "").localeCompare(a.last_settled_at ?? "") ||
      String(a.endpoint_id).localeCompare(String(b.endpoint_id)),
  );
  return hits[0] ?? null;
}

/** 読む資産の名前（英語の並び）。古い形の答えで欄が無ければ総称。 */
function assetsReadText(payment: PaymentProof): string {
  const names = payment.assets_read ?? [];
  return names.length > 0 ? names.join(" and ") : "the stablecoins it accepts";
}

export async function buildAfterPay(input: AfterPayInput, deps: AfterPayDeps): Promise<AfterPayResult> {
  const asOf = (deps.now ?? (() => new Date()))().toISOString();
  const until = deps.budgetMs === undefined ? null : Date.now() + deps.budgetMs;
  const { several_transfers: several, transfer_unread: unread, ...payment } = await deps.proof({ network: input.network, transaction: input.transaction, payer: input.payer });
  const grounds: AfterPayGround[] = [];
  const notChecked = {
    about: PAYEE_ABOUT,
    status: "not_checked" as const,
    paid_to: null,
    listing: null,
    listings_checked: 0,
    declared_pay_tos: [],
    declared_pay_tos_total: 0,
    declared_pay_tos_on_paid_network: [],
    listings_declaring_paid_to: null,
    past_payments: null,
    paid_to_listed_on: null,
    asks_now: null,
  };

  // 要約だけに使う読み。失敗しても答えは返す。ブロックの時刻は照合を待たせずに読み始める。
  const looked = async <T>(work: Promise<Looked<T>>): Promise<Looked<T>> => {
    const got = await within(work.catch((): Looked<T> => ({ state: "could_not_read" })), until);
    return got === UNFINISHED ? { state: "could_not_read" } : got;
  };
  const paidAt: Promise<Looked<string>> =
    deps.paidAt && payment.block !== null ? looked(deps.paidAt(payment)) : Promise.resolve({ state: "not_looked_up" });
  // どの取引でも同じ読みを 1 回だけ走らせる。送り主がその購入の財布と同じ時だけ「vet402 の購入」と言う。
  const own: Promise<Looked<OwnPurchase>> =
    deps.ownPurchase && (payment.status === "confirmed" || payment.status === "not_found")
      ? looked(deps.ownPurchase({ network: caipOf(payment.network), tx: payment.tx }).then((value) => ({ state: "read" as const, value })))
      : Promise.resolve({ state: "not_looked_up" });
  const base = { payment, grounds, asOf, input, severalTransfers: several === true, transferUnread: unread === true, paidAt, own, ownSummaryToo: deps.ownSummaryToo === true };

  if (payment.status !== "confirmed") {
    grounds.push(
      payment.status === "not_found" ? "payment_not_found" : payment.status === "failed" ? "payment_failed" : "unsupported_network",
    );
    const delivery = emptyDelivery("not_checked", null, "The payment is not a confirmed transfer, so delivery was not looked up.");
    return finish({ ...base, payee: notChecked, delivery });
  }
  // 宛先の違う送金が 2 つ以上: 相手を 1 つに決めず、受取先も届いた記録も照合しない。
  if (payment.ambiguous) {
    const delivery = emptyDelivery("not_checked", null, "This transaction pays more than one recipient, so vet402 did not pick a listing to look up.");
    return finish({ ...base, payee: notChecked, delivery });
  }
  if (!payment.to) {
    if (input.payer && payment.payer_found === false) grounds.push("payer_not_in_transaction");
    const delivery = emptyDelivery("not_checked", null, "vet402 did not read a recipient in this transaction, so delivery was not looked up.");
    return finish({ ...base, payee: notChecked, delivery });
  }

  const paidNetwork = caipOf(payment.network);
  // 受取先の照合が終わらなかった: 違うとも合うとも言わず、返金の根拠も付けない。
  const payeeUnfinished = (declared: string[]): Promise<AfterPayResult> =>
    finish({
      ...base,
      payee: { ...notChecked, paid_to: payment.to, ...declaredFields(declared, paidNetwork) },
      delivery: emptyDelivery("not_checked", paidNetwork, "The listing lookup did not finish, so delivery was not looked up. Ask again in 30 seconds."),
      unfinishedPayee: true,
    });

  let matchedBy: AfterPayListing["matched_by"];
  let candidates: AfterPayCandidate[];
  let declaringCount: number | null = null;
  if (input.url) {
    matchedBy = "url";
    const read = await within(deps.listingsByUrl(input.url, input.method), until);
    if (read === UNFINISHED) return payeeUnfinished([]);
    candidates = read;
  } else {
    matchedBy = "settlement_index";
    const byTx = await within(deps.listingsByTx(payment.tx), until);
    if (byTx === UNFINISHED) return payeeUnfinished([]);
    candidates = byTx;
    if (candidates.length === 0) {
      matchedBy = "payee_index";
      const byPayee = await within(deps.listingsByPayee(partyIdOf(payment.network, payment.to)), until);
      if (byPayee === UNFINISHED) return payeeUnfinished([]);
      candidates = byPayee;
      declaringCount = candidates.length;
    }
  }

  let compared = candidates.length === 0 ? null : compareAll(payment, candidates);
  let past: PastPayee | null = null;
  if (compared?.status === "mismatch") {
    const read = await within(pastPayeeOf(payment, candidates, deps), until);
    if (read === UNFINISHED) return payeeUnfinished(compared.declared);
    past = read;
    const hit = past ? candidates.find((c) => c.ref.observatory_id === past?.endpoint_id) : undefined;
    if (past && hit) compared = { ...compared, status: "past_payee_match", matchedCandidates: [hit] };
  }
  const payeeStatus: AfterPayPayeeStatus = compared ? compared.status : "no_listing";
  if (payeeStatus === "mismatch") grounds.push("paid_to_not_declared_pay_to");
  const shownCandidate = compared?.matched?.candidate ?? compared?.matchedCandidates[0] ?? candidates[0] ?? null;
  // 売り手へ読みに行くのは、呼び手が名指しした URL が掲載中で、その掲載が払った先を掲げていない時だけ。行くのは掲載の行の URL。
  const live =
    matchedBy === "url" && (payeeStatus === "mismatch" || payeeStatus === "no_declaration")
      ? candidates.find((c) => c.ref.catalog_status === "listed" && sameNetwork(splitPartyId(c.ref.payee_id ?? "")?.network ?? "", paidNetwork)) ??
        candidates.find((c) => c.ref.catalog_status === "listed")
      : undefined;
  const [elsewhere, asksNow] = await Promise.all([
    payeeStatus === "mismatch" && deps.payToHosts
      ? looked<PayToHosts>(deps.payToHosts(partyIdOf(paidNetwork, payment.to)).then((value) => ({ state: "read" as const, value })))
      : ({ state: "not_looked_up" } as Looked<PayToHosts>),
    live && deps.asksNow
      ? looked<AsksNow>(deps.asksNow({ url: live.ref.canonical_url, method: live.ref.method, network: paidNetwork, asset: payment.asset, paidTo: payment.to }).then((value) => ({ state: "read" as const, value })))
      : ({ state: "not_looked_up" } as Looked<AsksNow>),
  ]);
  const payee: AfterPayResult["payee"] = {
    about: PAYEE_ABOUT,
    status: payeeStatus,
    paid_to: payment.to,
    listing: shownCandidate ? listingOf(shownCandidate, matchedBy, compared?.matched?.accept ?? null) : null,
    listings_checked: candidates.length,
    ...declaredFields(compared?.declared ?? [], paidNetwork),
    listings_declaring_paid_to: declaringCount,
    past_payments: past ? { settled_payments: past.settled_payments, last_settled_at: past.last_settled_at } : null,
    paid_to_listed_on: elsewhere.state === "read" ? elsewhere.value : null,
    asks_now: asksNow.state === "read" ? asksNow.value : null,
  };

  let delivery: AfterPayResult["delivery"];
  let unfinishedDelivery = false;
  let last: Promise<Looked<LastDelivered>> = Promise.resolve({ state: "not_looked_up" });
  const distinctUrls = new Set((compared?.matchedCandidates ?? []).map((c) => `${c.ref.method} ${c.ref.canonical_url}`));
  const severalListings = matchedBy === "payee_index" && distinctUrls.size > 1;
  if (!shownCandidate) {
    delivery = emptyDelivery("not_checked", paidNetwork, "vet402 lists no endpoint for this URL or recipient.");
  } else if (severalListings) {
    delivery = emptyDelivery(
      "not_checked",
      paidNetwork,
      `${distinctUrls.size} listings name this recipient. Pass url to read the delivery record of the one you paid.`,
    );
  } else {
    if (deps.lastDelivered) {
      const shown = shownCandidate.ref;
      const sameListing = candidates.filter((c) => c.ref.method === shown.method && c.ref.canonical_url === shown.canonical_url);
      const endpointIds = [...new Set(sameListing.map((c) => c.ref.observatory_id).filter((id) => id !== null))];
      last = looked(deps.lastDelivered({ endpointIds, network: paidNetwork }).then((value) => ({ state: "read" as const, value })));
    }
    const record = await within(
      deps
        .delivery({
          url: shownCandidate.ref.canonical_url,
          method: shownCandidate.ref.method,
          network: paidNetwork,
          endpointId: compared?.matchedCandidates[0]?.ref.observatory_id ?? null,
        })
        .catch((error: unknown): typeof UNFINISHED => {
          if (error instanceof AfterPayReadUnfinished) return UNFINISHED;
          throw error;
        }),
      until,
    );
    if (record === UNFINISHED) {
      unfinishedDelivery = true;
      delivery = emptyDelivery("not_checked", paidNetwork, "The delivery record lookup did not finish. Ask again in 30 seconds.");
    } else if (!record) {
      delivery = emptyDelivery(
        "no_record_in_active_listings",
        paidNetwork,
        `vet402's delivery feed has no paid request by vet402 to this URL on ${paidNetwork} in the last ${AFTER_PAY_WINDOW_DAYS} days. That feed covers listings that are active in the catalog, so a delisted listing is not in it.`,
      );
    } else {
      const field = record.field;
      const nets = [...new Set(record.purchase_networks.map((n) => caipOf(n)))];
      const paidChainOnly =
        field.network !== null && sameNetwork(caipOf(field.network), paidNetwork);
      const countNetworks = paidChainOnly ? [paidNetwork] : nets;
      const status = deliveryStatusOf(field);
      if (status === "not_delivered") grounds.push("seller_not_delivering_in_vet402_record");
      if (status === "mixed") grounds.push("seller_mixed_delivery_in_vet402_record");
      delivery = {
        about: deliveryAbout(paidChainOnly ? "paid_chain" : "all_chains", paidNetwork),
        status,
        window_days: AFTER_PAY_WINDOW_DAYS,
        network: paidNetwork,
        counts_scope: paidChainOnly ? "paid_chain" : "all_chains",
        purchase_networks: countNetworks,
        paid_attempts_30d: field.paidAttempts30d,
        delivered_30d: field.delivered30d,
        settled_not_delivered_30d: field.settledNotDelivered30d,
        delivery_rate_band_30d: field.deliveryRateBand30d,
        last_delivered_at_30d: field.lastDeliveredAt30d,
        record_url: field.recordUrl,
        note: null,
      };
    }
  }
  const endpointIds = candidates.map((c) => c.ref.observatory_id);
  return finish({ ...base, payee, delivery, last, unfinishedDelivery, severalListings, elsewhere, asksNow, urlEndpointIds: matchedBy === "url" ? endpointIds : null });
}

function declaredFields(declared: string[], paidNetwork: string) {
  const onPaid = declared.filter((id) => sameNetwork(splitPartyId(id)?.network ?? "", paidNetwork));
  return {
    declared_pay_tos: declared.slice(0, AFTER_PAY_DECLARED_SHOWN),
    declared_pay_tos_total: declared.length,
    declared_pay_tos_on_paid_network: onPaid.slice(0, AFTER_PAY_DECLARED_SHOWN),
  };
}

type Parts = {
  payment: PaymentProof;
  payee: AfterPayResult["payee"];
  delivery: AfterPayResult["delivery"];
  grounds: AfterPayGround[];
  asOf: string;
  input: AfterPayInput;
  /** 同じ宛先への送金が 2 本以上あり、payment.amount はそのうちの 1 本。 */
  severalTransfers?: boolean;
  /** 支払いの送金はあるが、額か相手を読めなかった（無かったとは言わない）。 */
  transferUnread?: boolean;
  /** チェーンで見つからないが、vet402 自身の購入記録にある取引。 */
  recorded?: SummaryContext["recorded"];
};

type FinishParts = Parts & {
  severalListings?: boolean;
  paidAt: Promise<Looked<string>>;
  last?: Promise<Looked<LastDelivered>>;
  elsewhere?: Looked<PayToHosts>;
  asksNow?: Looked<AsksNow>;
  own: Promise<Looked<OwnPurchase>>;
  ownSummaryToo: boolean;
  /** 呼び手が送った URL の掲載の行。URL が無いか、読み終わらなかった時は null。 */
  urlEndpointIds?: (string | null)[] | null;
  unfinishedPayee?: boolean;
  unfinishedDelivery?: boolean;
};

/** 読んだ送金の送り主が、その購入の財布と同じ時だけ。送金が複数の時は、どれの話か決められないので言わない。 */
function ownOf(parts: FinishParts, own: Looked<OwnPurchase>): SummaryContext["own"] {
  const { from, to, network, ambiguous } = parts.payment;
  const row = own.state === "read" ? own.value : null;
  if (!row?.payer || !from || !to || ambiguous || parts.severalTransfers || !sameAddress(caipOf(network), row.payer, from)) return null;
  // その財布を payer に送った人には、自分の支払いとして答える。
  if (parts.input.payer && sameAddress(caipOf(network), parts.input.payer, from)) return null;
  const ids = parts.urlEndpointIds ?? null;
  const [bought, method] = [shownSellerUrl(row.url), /^[A-Z]{1,10}$/.test(row.method ?? "") ? `${row.method} ` : ""];
  return { bought: bought && `${method}${bought}`, payer: from, on: row.attempted_at.slice(0, 10), delivered: row.delivered, url: ids === null ? "not_compared" : ids.includes(row.endpoint_id) ? "this" : "another" };
}

const REFUND_ABOUT =
  "An empty grounds list means vet402 found no reason here to dispute this payment. It does not say that a usable response reached you. summary leaves out a record of deliveries alone, which is in delivery. vet402 has no contact for the seller to give you.";
const REFUND_ABOUT_OWN = "This is vet402's own purchase, so there is no text for you to send a seller. If the wallet in payment.from is yours, ask again with payer set to it.";

async function finish(parts: FinishParts): Promise<AfterPayResult> {
  const [paidAt, last, ownRead] = await Promise.all([parts.paidAt, parts.last ?? ({ state: "not_looked_up" } as const), parts.own]);
  const own = ownOf(parts, ownRead);
  // チェーンで見つからない取引が vet402 の購入記録にあれば、「まだ無い」でなく「今は読めなかった」と言う。
  const row = parts.payment.status === "not_found" && ownRead.state === "read" ? ownRead.value : null;
  const recorded = row ? { on: row.attempted_at.slice(0, 10), delivered: row.delivered } : null;
  // vet402 自身の購入は、その要求に中身が返ったかを知っている。「答えたかは言わない」と並べない。
  const delivery = own ? { ...parts.delivery, about: ownDeliveryAbout(parts.delivery.about, own.delivered) } : parts.delivery;
  const context: SummaryContext = {
    payment: parts.payment,
    payee: parts.payee,
    delivery,
    payerSent: parts.input.payer !== null,
    severalTransfers: parts.severalTransfers === true,
    severalListings: parts.severalListings === true,
    transferUnread: parts.transferUnread === true,
    unfinished: { payee: parts.unfinishedPayee === true, delivery: parts.unfinishedDelivery === true },
    last,
    elsewhere: parts.elsewhere ?? { state: "not_looked_up" },
    asksNow: parts.asksNow ?? { state: "not_looked_up" },
    paidAt,
    asOf: parts.asOf,
    hasGrounds: parts.grounds.length > 0,
    own,
    recorded,
  };
  const summary = afterPaySummary(context);
  return {
    summary,
    type: AFTER_PAY_TYPE,
    payment: parts.payment,
    payee: parts.payee,
    delivery,
    refund_basis: { about: own ? REFUND_ABOUT_OWN : REFUND_ABOUT, grounds: parts.grounds, summary: own && !parts.ownSummaryToo ? null : refundSummary({ ...parts, recorded }) },
    null_reasons: nullReasonsOf({ summary, payment: parts.payment, payee: parts.payee, delivery }, context),
    as_of: parts.asOf,
    documentation: AFTER_PAY_DOCS,
  };
}

const SUMMARY_DECLARED_SHOWN = 5;

/** 桁を知っている資産は小数で（0.007 USDC）、知らない資産は読んだ数のまま。資産の住所は両方に書く。 */
function movedAmount(p: Parts["payment"]): string {
  const known = tokenAmountOf(p.network, p.asset, p.amount);
  if (known) return `${amountText(known)} (asset ${p.asset})`;
  return `${p.amount ?? "an unknown amount"} atomic units of ${p.asset ?? "an unknown asset"}`;
}

/** 売り手に送れる英語。事実だけを並べ、vet402 の記録と呼び手の主張を混ぜない。 */
export function refundSummary(parts: Parts): string {
  const { payment, payee, delivery, grounds } = parts;
  const lines: string[] = [];
  const inBlock = payment.block ? ` in block ${payment.block}` : "";
  if (payment.status === "not_found" && parts.recorded) {
    lines.push(`Transaction ${payment.tx} on ${payment.network} is in vet402's own purchase record, from ${parts.recorded.on}. vet402 could not read it on chain for this answer.`);
  } else if (payment.status === "not_found") {
    lines.push(`Transaction ${payment.tx} was not found on ${payment.network} yet. It may not be indexed yet. Check again later.`);
  } else if (payment.status === "failed") {
    lines.push(`Transaction ${payment.tx} on ${payment.network} failed on chain${payment.block ? ` in block ${payment.block}` : ""}. No funds moved.`);
  } else if (payment.status === "unsupported_network") {
    lines.push(`vet402 does not read ${payment.network}, so transaction ${payment.tx} was not checked.`);
  } else if (payment.ambiguous) {
    lines.push(
      `Transaction ${payment.tx} on ${payment.network} is confirmed${inBlock}. It pays more than one recipient, so vet402 cannot tell which transfer is this payment and did not compare the recipient.${parts.input.payer || payment.network.startsWith("solana:") ? "" : " Pass payer to read the transfers from one wallet."}`,
    );
  } else if (!payment.to) {
    const reads = `On ${payment.network} vet402 reads transfers of ${assetsReadText(payment)}.`;
    if (payment.from) {
      lines.push(`Transaction ${payment.tx} on ${payment.network} is confirmed${inBlock}. vet402 read a transfer from ${payment.from} and could not read its recipient.`);
    } else if (parts.input.payer && payment.payer_found === false) {
      lines.push(`Transaction ${payment.tx} on ${payment.network} is confirmed${inBlock}. ${reads} The transfers of those assets in it do not come from ${parts.input.payer}.`);
    } else if (parts.transferUnread) {
      lines.push(`Transaction ${payment.tx} on ${payment.network} is confirmed${inBlock}. ${reads} It could not read the amount of the payment in this transaction.`);
    } else {
      lines.push(
        `Transaction ${payment.tx} on ${payment.network} is confirmed${inBlock}. ${reads} It found none of them${parts.input.payer ? ` from ${parts.input.payer}` : ""} in this transaction. A transfer of another asset is not checked here.`,
      );
    }
  } else {
    lines.push(
      `Payment: transaction ${payment.tx} on ${payment.network}, confirmed in block ${payment.block ?? "unknown"}, moved ${movedAmount(payment)} from ${payment.from ?? "an unknown sender"} to ${payment.to}.${payment.explorer ? ` Explorer: ${payment.explorer}` : ""}`,
    );
    if (parts.severalTransfers) lines.push("This transaction has several transfers to that address. The amount above is one of them.");
    const l = payee.listing;
    const declaredCount = payee.declared_pay_tos_total;
    if (payee.status === "match" && l) {
      lines.push(
        `Recipient: ${payment.network}:${payment.to} is ${declaredCount === 1 ? "the one payTo" : `one of the ${declaredCount} payTo entries`} the vet402 catalog lists for ${l.method} ${l.url} across ${counted(payee.listings_checked, "listing row", "listing rows")}.`,
      );
    } else if (payee.status === "payee_match_asset_unverified" && l) {
      lines.push(
        `Recipient: ${payment.network}:${payment.to} is a payTo the vet402 catalog lists for ${l.method} ${l.url}. The asset of this payment (${payment.asset ?? "unknown"}) is not the asset written in that catalog entry, or is written differently, so vet402 did not confirm the asset. This is not counted as a wrong recipient.`,
      );
    } else if (payee.status === "past_payee_match" && l) {
      const n = payee.past_payments?.settled_payments ?? 0;
      const last = payee.past_payments?.last_settled_at;
      lines.push(
        `Recipient: ${payment.network}:${payment.to} is not the recipient the vet402 catalog lists now for ${l.method} ${l.url}. vet402's own purchase record has ${n} settled ${n === 1 ? "payment" : "payments"} to it for this listing on this chain${last ? `, the latest at ${last}` : ""}. This is not counted as a wrong recipient.`,
      );
    } else if (payee.status === "mismatch" && l) {
      const shown = payee.declared_pay_tos.slice(0, SUMMARY_DECLARED_SHOWN).join(", ");
      const more = declaredCount > SUMMARY_DECLARED_SHOWN ? ` and ${declaredCount - SUMMARY_DECLARED_SHOWN} more` : "";
      lines.push(
        `Recipient: the vet402 catalog lists ${counted(declaredCount, "payTo entry", "payTo entries")} for ${l.method} ${l.url} across ${counted(payee.listings_checked, "listing row", "listing rows")} (${shown}${more}). ${declaredCount === 1 ? "It is not" : "None of them is"} ${payment.network}:${payment.to} with this asset.`,
      );
    } else if (payee.status === "no_declaration" && l) {
      lines.push(`Recipient: the vet402 catalog lists ${l.method} ${l.url} without a payTo, so the recipient was not compared.`);
    } else if (payee.status === "not_checked") {
      lines.push("Recipient: the lookup did not finish, so the recipient was not compared.");
    } else {
      lines.push(`Recipient: no listing in the vet402 catalog matches this payment, so the recipient was not compared.`);
    }
    // 届いた記録だけの時は、呼び手が売り手に送る文に入れない（delivery の欄には出る。about がそう言う）。
    if (delivery.status === "delivered") {
      // 書かない
    } else if (delivery.status === "not_delivered" || delivery.status === "mixed" || delivery.status === "no_settled_record") {
      const rest = unjudgedAttempts(delivery.paid_attempts_30d ?? 0, delivery.delivered_30d ?? 0, delivery.settled_not_delivered_30d ?? 0);
      const counts = `Delivered with a non-empty 2xx: ${delivery.delivered_30d}. Paid without that: ${delivery.settled_not_delivered_30d}.${rest > 0 ? ` In the other ${rest}, vet402 confirmed no payment, could not judge the result, or caused it itself.` : ""} Record: ${delivery.record_url}`;
      if (delivery.counts_scope === "paid_chain") {
        lines.push(
          `Delivery record on ${delivery.network}: in the last ${delivery.window_days} days vet402 made ${counted(delivery.paid_attempts_30d, "paid request", "paid requests")} to this listing itself. ${counts}`,
        );
      } else {
        const nets = delivery.purchase_networks.length > 0 ? ` (chains in this window: ${delivery.purchase_networks.join(", ")})` : "";
        lines.push(
          `Delivery record: in the last ${delivery.window_days} days vet402 made ${counted(delivery.paid_attempts_30d, "paid request", "paid requests")} to this listing itself, counted on any chain${nets}. ${counts}`,
        );
      }
    } else if (delivery.note) {
      lines.push(`Delivery record: ${delivery.note}`);
    }
  }
  if (grounds.includes("paid_to_not_declared_pay_to")) {
    lines.push(
      "Request: this payment went to an address the listing does not name now. vet402 compares with the current listing and its own purchases, so an earlier recipient of this API can be missing here. Please confirm who received it and refund it if it was not meant for this API.",
    );
  } else if (grounds.includes("seller_not_delivering_in_vet402_record")) {
    lines.push("Request: vet402's own paid requests to this listing were settled without a usable response. If my paid request also came back without one, please refund this payment.");
  } else if (grounds.includes("seller_mixed_delivery_in_vet402_record")) {
    lines.push("Request: some of vet402's own paid requests to this listing were settled without a usable response. If my paid request was one of those, please refund this payment.");
  }
  lines.push(`Checked by vet402 at ${parts.asOf}. vet402 read the chain and its own purchase records; it did not see the response this payer received.`);
  return lines.join("\n");
}
