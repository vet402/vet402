/**
 * How one purchase is paid: through Protect (the money comes back if nothing is delivered), directly, or not at all.
 * Pure functions. Nothing here signs, reads a file, or talks to a process, and no tool calls it yet.
 *
 * The rules are the rows of {@link BUY_ROUTE_RULES}. The first row that matches decides. Every row that pays names what
 * it needs, and a case that no row matches pays nothing. A row that does not pay says "not_paid" only when neither the
 * order nor the records of this computer hold a payment for what was asked, see {@link knownState}.
 *
 * What Protect answers is read strictly: an unknown value or a missing field becomes "unread" or "unclear", and both
 * end in a row that does not pay.
 */
import type { ToolPaymentState } from "./paid-content.js";

// ---- What protect_order says ----

export type OrderState = "none" | "open" | "paid" | "returned" | "unread";
export type OrderReading = {
  state: OrderState;
  paymentInfoHash: string | null;
  /** Set when another order at the same seller is meant. The seller chose this text: never put it into a sentence. */
  other: { url: string; method: string } | null;
};

const ORDER_STATES: readonly string[] = ["none", "open", "paid", "returned", "unread"] satisfies OrderState[];
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

export const ORDER_UNREAD: OrderReading = { state: "unread", paymentInfoHash: null, other: null };

function fieldsOf(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || "error" in raw) return null;
  return raw as Record<string, unknown>;
}

/** Reads an answer of `protect_order`. Anything that is not exactly in the agreed shape is "unread". */
export function readProtectOrder(raw: unknown): OrderReading {
  const o = fieldsOf(raw);
  if (o === null || typeof o.state !== "string" || !ORDER_STATES.includes(o.state)) return ORDER_UNREAD;
  const hash = o.paymentInfoHash;
  if (hash !== null && (typeof hash !== "string" || !HASH_RE.test(hash))) return ORDER_UNREAD;
  const named = o.url !== undefined || o.method !== undefined;
  if (named && (typeof o.url !== "string" || typeof o.method !== "string")) return ORDER_UNREAD;
  const state = o.state as OrderState;
  // These contradict themselves: "none" with an order in it, an order without its number, and an order that is over
  // but is not the one that was asked for (Protect names another order only when it is open or could not be read).
  if (state === "none" ? hash !== null || named : state !== "unread" && hash === null) return ORDER_UNREAD;
  if (named && (state === "paid" || state === "returned")) return ORDER_UNREAD;
  return { state, paymentInfoHash: hash, other: named ? { url: o.url as string, method: o.method as string } : null };
}

// ---- What protect_quote says ----

/** The reasons of a clear "no". `order_open` is one of them, but it never leads to another way to pay. */
export type QuoteNo = "not_offered" | "amount_out_of_range" | "order_open" | "closed" | "unreadable";
export type QuoteReading =
  | { kind: "ok"; amountUsd: number; network: string; refundDecidedWithinSec: number; requiredKeys: string[] | null }
  /** `not_set_up`: Protect was never used on this computer, see {@link protectNeverUsed}. Protect itself never says it. */
  | { kind: "no"; reason: QuoteNo | "not_set_up" }
  | { kind: "unclear" };

const QUOTE_NOS: readonly string[] = ["not_offered", "amount_out_of_range", "order_open", "closed", "unreadable"] satisfies QuoteNo[];
export const QUOTE_UNCLEAR: QuoteReading = { kind: "unclear" };

const numberOrNull = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
const textOrNull = (v: unknown): v is string | null => v === null || (typeof v === "string" && v !== "");

/** Reads an answer of `protect_quote`. `maxUsd` is what was asked: an offer above it is not a clear answer. */
export function readProtectQuote(raw: unknown, maxUsd: number): QuoteReading {
  const q = fieldsOf(raw);
  if (q === null || typeof q.available !== "boolean" || typeof q.reason !== "string") return QUOTE_UNCLEAR;
  if (q.refund !== "full_if_not_delivered" && q.refund !== "none") return QUOTE_UNCLEAR;
  if (!numberOrNull(q.amount_usd) || !textOrNull(q.network) || !numberOrNull(q.refund_decided_within_sec)) return QUOTE_UNCLEAR;
  const keys = q.required_keys;
  if (keys !== null && !(Array.isArray(keys) && keys.every((k) => typeof k === "string"))) return QUOTE_UNCLEAR;
  if (!q.available) return QUOTE_NOS.includes(q.reason) ? { kind: "no", reason: q.reason as QuoteNo } : QUOTE_UNCLEAR;
  if (q.reason !== "ok" || q.refund !== "full_if_not_delivered") return QUOTE_UNCLEAR;
  if (q.amount_usd === null || q.amount_usd <= 0 || !(q.amount_usd <= maxUsd)) return QUOTE_UNCLEAR;
  if (q.network === null || q.refund_decided_within_sec === null) return QUOTE_UNCLEAR;
  return { kind: "ok", amountUsd: q.amount_usd, network: q.network, refundDecidedWithinSec: q.refund_decided_within_sec, requiredKeys: keys };
}

// ---- What protect_pay says ----

export type PayReading = {
  /** `ask`: this call signed nothing, so {@link knownState} says what is known of the money. */
  state: "paid" | "may_have_paid" | "ask";
  /** Set when this call signed: the order that has to be read as "returned" before the money counts as back. */
  signedOrder: string | null;
  /** Null when the answer does not say it. */
  signedNow: boolean | null;
  /** `resume_only` found nothing to receive. */
  nothingToResume: boolean;
};

const PAY_UNCLEAR: PayReading = { state: "may_have_paid", signedOrder: null, signedNow: null, nothingToResume: false };

/** Reads an answer of `protect_pay`. No answer, an error and an unknown shape all leave the money open. */
export function readProtectPay(raw: unknown): PayReading {
  const p = fieldsOf(raw);
  if (p === null || typeof p.paid !== "boolean" || typeof p.signedNow !== "boolean" || p.authorizationUncertain !== undefined) return PAY_UNCLEAR;
  // What `previousOrder` says is about another order, and then what was asked for is not paid by this answer.
  if (p.paid) return p.previousOrder === undefined ? { ...PAY_UNCLEAR, state: "paid", signedNow: p.signedNow } : PAY_UNCLEAR;
  if (p.signedNow) return { ...PAY_UNCLEAR, signedNow: true, signedOrder: typeof p.paymentInfoHash === "string" && HASH_RE.test(p.paymentInfoHash) ? p.paymentInfoHash : null };
  return { state: "ask", signedOrder: null, signedNow: false, nothingToResume: p.nothingToResume === true };
}

/** What to tell the caller after `protect_pay`. `order` and `earlier` were read after its answer. */
export function stateAfterProtectPay(pay: PayReading, order: OrderReading, earlier: ToolPaymentState): ToolPaymentState {
  if (pay.state === "ask") return knownState(order, earlier);
  if (pay.state === "may_have_paid" && order.state === "returned" && sameOrder(pay.signedOrder, order)) return knownState(order, earlier);
  return pay.state;
}

/**
 * How the summary starts, and what was spent, when the caller asked to buy something again and this call signed nothing.
 * `payment_state` can then be "paid" for the earlier purchase, and that must not read as a second one.
 */
export function nothingBoughtAgain(buyAgain: string | null, signedNow: boolean | null): { summaryStart: string; spentUsd: 0 } | null {
  return buyAgain !== null && signedNow === false
    ? { summaryStart: "This call bought nothing. The state below is that of the earlier purchase.", spentUsd: 0 }
    : null;
}

// ---- A computer that never used Protect ----

/** Agreed with Protect on 2026-12-30. All four have to hold. */
export type ProtectNeverUsedFacts = {
  /** The spend ledger is on and was read. */
  ledgerRead: boolean;
  /** Rows of the ledger with the tool `protect_pay`, in any state. */
  protectRows: number;
  /** A Protect config was given to this server. True also when it cannot be read, is broken, or its process does not start. */
  configGiven: boolean;
  /** The mark `protect-used` is there, or could not be looked for. It is made before the first order and never removed. */
  usedMark: boolean;
};

export function protectNeverUsed(f: ProtectNeverUsedFacts): boolean {
  return f.ledgerRead === true && f.protectRows === 0 && f.configGiven === false && f.usedMark === false;
}

/** What to go by when Protect was not asked. With one condition missing, it counts as an order that could not be read. */
export function readingsWithoutProtect(f: ProtectNeverUsedFacts): { order: OrderReading; quote: QuoteReading } {
  return protectNeverUsed(f)
    ? { order: { state: "none", paymentInfoHash: null, other: null }, quote: { kind: "no", reason: "not_set_up" } }
    : { order: ORDER_UNREAD, quote: QUOTE_UNCLEAR };
}

// ---- The rules ----

export type BuyVerdict = "allow" | "warn" | "no_record" | "block" | "not_checked";

export type BuyFacts = {
  ledger: "ok" | "off" | "unreadable";
  walletReady: boolean;
  /** Protect pays from the wallet of this server. True when Protect was never used. */
  sameWallet: boolean;
  order: OrderReading;
  /** The order and the records were read again after `resume_other` or `resume_and_read`. It happens once in one purchase. */
  readAgain: boolean;
  /** The `payment_info_hash` of an earlier answer, when the caller wants to buy that again. */
  buyAgain: string | null;
  /** The number of the newest purchase of this request on the spend ledger. Null when Protect made it and still has the order. */
  boughtBefore: string | null;
  /** What `earlierPaymentState` says of this request. Leave it "may_have_paid" when that could not be read. */
  earlier: ToolPaymentState;
  verdict: BuyVerdict;
  /** Leave it {@link QUOTE_UNCLEAR} until Protect was asked. */
  quote: QuoteReading;
  /** The request has a body or headers. `protect_pay` takes neither. */
  needsBodyOrHeaders: boolean;
  refund: "preferred" | "required" | "not_needed";
};

/**
 * The three that resume call `protect_pay` with `resume_only`, and buy nothing.
 * - `resume`: for the content of the order that was asked for. It goes to the caller.
 * - `resume_other`: for an order that stands in the way, in `order.other` or at the same URL without a body and headers.
 *   Its content is not what was asked for. Then read `protect_order` and the records again and decide with `readAgain`.
 * - `resume_and_read`: Protect closes the ledger row of an order that is over. Then read and decide in the same way.
 */
export type BuyAction = "protect" | "direct" | "resume" | "resume_other" | "resume_and_read" | "stop";

export type BuyRouteRule = {
  id: string;
  when: (f: BuyFacts) => boolean;
  act: BuyAction | ((f: BuyFacts) => BuyAction);
  /** `answer`: the answer of the action says it. `known`: {@link knownState}. */
  state: "answer" | "known" | "may_have_paid" | ((f: BuyFacts) => "answer" | "known" | "paid" | "may_have_paid");
  reason: (f: BuyFacts) => string;
};

const sameOrder = (hash: string | null, order: OrderReading): boolean =>
  typeof hash === "string" && order.paymentInfoHash !== null && hash.toLowerCase() === order.paymentInfoHash.toLowerCase();

/**
 * What is known of the money for what was asked, before anything new is signed. `earlierPaymentState` alone is not
 * enough: it says "not_paid" of a purchase whose answer was delivered, and it does not see an order that has no row.
 */
export function knownState(order: OrderReading, earlier: ToolPaymentState): ToolPaymentState {
  if (order.state === "paid" || earlier === "paid") return "paid";
  const orderSaysNothingPaid = order.state === "none" || order.state === "returned" || (order.state === "open" && order.other !== null);
  return orderSaysNothingPaid && earlier === "not_paid" ? "not_paid" : "may_have_paid";
}

/** {@link knownState}, and a purchase that was paid directly and has its answer is "paid" too. */
export function knownOf(f: Pick<BuyFacts, "order" | "earlier" | "boughtBefore">): ToolPaymentState {
  const known = knownState(f.order, f.earlier);
  return known === "not_paid" && f.boughtBefore !== null ? "paid" : known;
}

/** The reasons of Protect after which the same thing may be paid directly, with the words for each. */
const NO_REFUND_BECAUSE: Readonly<Partial<Record<string, string>>> = {
  not_offered: "this seller does not offer Protect for it",
  amount_out_of_range: "the price is outside what Protect takes",
  closed: "Protect takes no new orders now",
  unreadable: "Protect could not be read",
  not_set_up: "Protect is not set up on this computer",
};

/** Why there is no refund on the direct way, or null when Protect gave no clear answer and that way is closed. */
function noRefundBecause(f: BuyFacts): string | null {
  if (f.quote.kind === "no") return NO_REFUND_BECAUSE[f.quote.reason] ?? null;
  return f.quote.kind === "ok" && f.needsBodyOrHeaders ? "Protect cannot send the body or headers of this request" : null;
}

const VERDICTS_THAT_MAY_BUY: readonly BuyVerdict[] = ["allow", "warn", "no_record"];
/** `buy_again` names the newest purchase that was paid directly. */
export const buysDirectAgain = (f: BuyFacts): boolean => f.buyAgain !== null && f.boughtBefore !== null && f.buyAgain.toLowerCase() === f.boughtBefore.toLowerCase();
const buysThisAgain = (f: BuyFacts): boolean => (f.order.state === "paid" || f.order.state === "returned") && sameOrder(f.buyAgain, f.order);

/** For the rows that stop after Protect was asked: `order_open` and an unclear answer leave an earlier payment open. */
const knownUnlessUnclear = (f: BuyFacts): "known" | "may_have_paid" => (f.quote.kind !== "ok" && noRefundBecause(f) === null ? "may_have_paid" : "known");

/** S8_IMPL_DESIGN.md §2, in its order. */
export const BUY_ROUTE_RULES: readonly BuyRouteRule[] = [
  { id: "ledger_or_wallet", when: (f) => f.ledger !== "ok" || f.walletReady !== true, act: "stop", state: "known", reason: () => "The spend ledger or the wallet could not be used." },
  {
    id: "order_unread",
    when: (f) => f.sameWallet !== true || !["none", "open", "paid", "returned"].includes(f.order.state),
    act: "stop",
    state: "may_have_paid",
    reason: (f) => (f.sameWallet === true ? "An earlier purchase may still go through." : "Protect pays from another wallet than this server."),
  },
  {
    // Protect finds an order by url and method, so this one was made without the body or headers of this request.
    id: "order_of_plain_request",
    when: (f) => f.needsBodyOrHeaders !== false && f.order.other === null && f.order.state !== "none",
    act: (f) => (f.order.state === "open" && f.readAgain === false ? "resume_other" : "stop"),
    state: "known",
    reason: (f) => (f.order.state === "open" ? "An order for this URL without a body or headers is still open." : "There is a record of a purchase at this URL without a body or headers."),
  },
  {
    id: "order_open",
    when: (f) => f.order.state === "open",
    act: (f) => (f.order.other === null ? "resume" : f.readAgain === false ? "resume_other" : "stop"),
    state: (f) => (f.order.other === null ? "answer" : "known"),
    reason: (f) => (f.order.other === null ? "An order for this is still open." : "Another order at this seller is still open."),
  },
  { id: "already_paid", when: (f) => f.order.state === "paid" && !buysThisAgain(f), act: "resume", state: "known", reason: () => "This was already bought." },
  { id: "money_came_back", when: (f) => f.order.state === "returned" && !buysThisAgain(f), act: "resume", state: "known", reason: () => "The money for this came back." },
  {
    id: "again_after_reading",
    when: (f) => buysThisAgain(f) && f.earlier !== "not_paid" && f.readAgain === false,
    act: "resume_and_read",
    state: "known",
    reason: () => "The record of the earlier purchase has to be read again.",
  },
  {
    id: "earlier_payment",
    when: (f) => f.earlier !== "not_paid",
    act: "stop",
    state: "known",
    reason: (f) => {
      if (f.earlier === "paid") return "An earlier payment for this went through, and its answer was not confirmed.";
      return buysThisAgain(f) ? "The record of the earlier purchase is not closed yet. Try again later." : "An earlier payment for this may still go through.";
    },
  },
  {
    // The answer can be lost after this server wrote it, and nobody here learns of that. So the same call never pays twice.
    id: "bought_before",
    when: (f) => f.boughtBefore !== null && !buysDirectAgain(f) && !buysThisAgain(f),
    act: "stop",
    state: (f) => (typeof f.boughtBefore === "string" ? "paid" : "may_have_paid"),
    reason: () => "This was already bought, and its answer was sent. To buy it again, call buy with this payment_info_hash as buy_again.",
  },
  {
    id: "verdict",
    when: (f) => !VERDICTS_THAT_MAY_BUY.includes(f.verdict),
    act: "stop",
    state: "known",
    reason: (f) => (f.verdict === "block" ? "vet402 advises against this seller." : "vet402 could not check this seller."),
  },
  {
    id: "again_without_record",
    when: (f) => f.buyAgain !== null && f.order.state === "none" && !buysDirectAgain(f),
    act: "stop",
    state: knownUnlessUnclear,
    reason: () => "This computer has no record of the purchase that buy_again names. To buy it new, leave out buy_again.",
  },
  {
    id: "protect",
    when: (f) => f.quote.kind === "ok" && f.needsBodyOrHeaders === false && (f.order.state === "none" || buysThisAgain(f)),
    act: "protect",
    state: "answer",
    reason: () => "The money comes back if the content is not delivered.",
  },
  {
    id: "refund_required",
    when: (f) => f.refund !== "preferred" && f.refund !== "not_needed",
    act: "stop",
    state: knownUnlessUnclear,
    reason: () => "A refund was required, and Protect cannot take this now.",
  },
  { id: "quote_unclear", when: (f) => noRefundBecause(f) === null, act: "stop", state: "may_have_paid", reason: () => "Protect gave no clear answer." },
  {
    id: "refund_unknown",
    when: (f) => f.quote.kind === "no" && f.quote.reason === "unreadable" && f.refund !== "not_needed",
    act: "stop",
    state: "known",
    reason: () => "Protect could not be read, so it is not known whether a refund applies. Try again later.",
  },
  {
    id: "direct",
    when: (f) => f.order.state === "none" && noRefundBecause(f) !== null,
    act: "direct",
    state: "answer",
    // It does not say that anything was paid: safe_pay can still refuse.
    reason: (f) => `No refund applies, because ${noRefundBecause(f)}.`,
  },
  { id: "not_again", when: () => true, act: "stop", state: "known", reason: () => "This cannot be bought again through Protect now." },
];

export type BuyRouteDecision = {
  act: BuyAction;
  /** The `id` of the row that decided. */
  rule: string;
  /** `answer`: only the answer of the action says it, so there is nothing to tell the caller before that. */
  state: ToolPaymentState | "answer";
  /** A fixed sentence. Nothing that a seller chose is in it. */
  reason: string;
};

/** `rules` is for tests that take one row out. */
export function chooseBuyRoute(f: BuyFacts, rules: readonly BuyRouteRule[] = BUY_ROUTE_RULES): BuyRouteDecision {
  const rule = rules.find((r) => r.when(f));
  if (rule === undefined) return { act: "stop", rule: "no_rule", state: "may_have_paid", reason: "No rule allows this purchase." };
  const state = typeof rule.state === "function" ? rule.state(f) : rule.state;
  return {
    act: typeof rule.act === "function" ? rule.act(f) : rule.act,
    rule: rule.id,
    state: state === "known" ? knownOf(f) : state,
    reason: rule.reason(f),
  };
}
