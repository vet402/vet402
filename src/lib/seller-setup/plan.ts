import { canonicalNetworkId } from "@/lib/observatory/chains";

/** In the order a shop does them. The purchase is last, and it counts only when it is after the last change of the parts that are done. */
const PARTS = ["terms", "protect", "receipts", "invoices", "test_buy"] as const;
export type SetupPart = (typeof PARTS)[number];
/** `blocked` waits for the terms. `unread` is not known, and is never counted as done or as missing. */
export type StepState = "done" | "todo" | "blocked" | "unread" | "not_open";
export type StepReason =
  | "ok" | "unread" | "not_open" | "skipped" | "needs_terms"
  | "terms_have_problems" | "no_offer"
  | "not_registered" | "pays_another_wallet" | "takes_no_new_shops"
  | "no_receipt" | "no_invoice_page"
  | "no_purchase" | "not_delivered" | "not_a_current_offer" | "older_than_last_change";
export type Step = { part: SetupPart; state: StepState; reason: StepReason };
export type Next = { done: true } | { part: SetupPart; action: "do" | "read_again" };
export type Offer = { network: string; asset: string; pay_to: string; amount: string };

type Read<T> = T | "unread";
export type SellerSetupInput = {
  now_ms: number;
  /** The 402 answer of one URL and method. `changed_at_ms` is when these offers were first seen as they are now. */
  terms: Read<{ problems: string[]; offers: Offer[]; changed_at_ms: number }>;
  protect: Read<{ registered: boolean; takes_new: boolean; pay_to: string | null; network: string | null; changed_at_ms: number }> | "not_open";
  receipts: Read<{ issued: boolean; changed_at_ms: number }> | "not_open";
  invoices: Read<{ page_url: string | null; changed_at_ms: number }> | "not_open";
  /** The last purchase of the same URL and method. Null when there is none. */
  test_buy: Read<Omit<Offer, "amount"> & { delivered: boolean; bought_at_ms: number }> | null;
  skip?: ("receipts" | "invoices")[];
};
export type SellerSetupResult = { ok: true; steps: Step[]; next: Next } | { ok: false; problems: string[] };

type Check = (v: unknown) => boolean;
const text: Check = (v) => typeof v === "string" && v.length > 0;
const bool: Check = (v) => typeof v === "boolean";
const orNull = (check: Check): Check => (v) => v === null || check(v);
/** An array without holes or named fields. */
const listOf = (check: Check): Check => (v) => Array.isArray(v) && Object.keys(v).length === v.length && Object.keys(v).every((k, i) => k === String(i)) && v.every(check);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const shape = (fields: Record<string, Check>): Check => (v) =>
  isObject(v) && Object.keys(v).every((k) => Object.hasOwn(fields, k)) && Object.entries(fields).every(([k, check]) => check(v[k]));
const unreadOr = (check: Check): Check => (v) => v === "unread" || check(v);
const openOr = (check: Check): Check => (v) => v === "not_open" || unreadOr(check)(v);

function problemsOf(v: unknown): string[] {
  if (!isObject(v)) return ["input"];
  const now = v.now_ms;
  // A time after now would make an old purchase look new, or no purchase new enough.
  const nowOk = Number.isSafeInteger(now) && (now as number) >= 0;
  const time: Check = (t) => Number.isSafeInteger(t) && (t as number) >= 0 && (!nowOk || (t as number) <= (now as number));
  const offer = { network: text, asset: text, pay_to: text };
  const fields: Record<keyof SellerSetupInput, Check> = {
    now_ms: (t) => Number.isSafeInteger(t) && (t as number) >= 0,
    terms: unreadOr(shape({ problems: listOf(text), offers: listOf(shape({ ...offer, amount: text })), changed_at_ms: time })),
    protect: openOr(shape({ registered: bool, takes_new: bool, pay_to: orNull(text), network: orNull(text), changed_at_ms: time })),
    receipts: openOr(shape({ issued: bool, changed_at_ms: time })),
    invoices: openOr(shape({ page_url: orNull(text), changed_at_ms: time })),
    test_buy: orNull(unreadOr(shape({ ...offer, delivered: bool, bought_at_ms: time }))),
    skip: (s) => s === undefined || listOf((p) => p === "receipts" || p === "invoices")(s),
  };
  const unknown = Object.keys(v).filter((k) => !Object.hasOwn(fields, k)).map(() => "unknown_field");
  return [...new Set([...unknown, ...Object.entries(fields).filter(([k, check]) => !check(v[k])).map(([k]) => k)])];
}

/** EVM addresses mean the same in either case. Base58 ones do not. */
const fold = (id: string): string => (/^0x/i.test(id) ? id.toLowerCase() : id);
const sameId = (a: string, b: string): boolean => fold(a) === fold(b);
const sameChain = (a: string, b: string): boolean => a === b || canonicalNetworkId(a) === canonicalNetworkId(b);

function stepsOf(input: SellerSetupInput): Step[] {
  const { terms, protect, receipts, invoices, test_buy: buy, skip = [] } = input;
  const offers = terms === "unread" ? [] : terms.offers;
  const reasons: Record<SetupPart, StepReason> = {
    terms: terms === "unread" ? terms : terms.problems.length > 0 ? "terms_have_problems" : offers.length === 0 ? "no_offer" : "ok",
    protect: typeof protect === "string" ? protect
      : !protect.registered ? (protect.takes_new ? "not_registered" : "takes_no_new_shops")
      : offers.some((o) => protect.network !== null && protect.pay_to !== null && sameChain(o.network, protect.network) && sameId(o.pay_to, protect.pay_to)) ? "ok"
      // Terms that were not read cannot show that the wallet differs.
      : terms === "unread" ? terms : "pays_another_wallet",
    receipts: skip.includes("receipts") ? "skipped" : typeof receipts === "string" ? receipts : receipts.issued ? "ok" : "no_receipt",
    invoices: skip.includes("invoices") ? "skipped" : typeof invoices === "string" ? invoices : invoices.page_url !== null ? "ok" : "no_invoice_page",
    test_buy: "ok",
  };
  const changes = [terms, protect, receipts, invoices]
    .filter((x, i) => reasons[PARTS[i]] === "ok" && typeof x === "object")
    .map((x) => (x as { changed_at_ms: number }).changed_at_ms);
  reasons.test_buy = buy === null ? "no_purchase" : buy === "unread" || terms === "unread" ? "unread"
    : !buy.delivered ? "not_delivered"
    : !offers.some((o) => sameChain(o.network, buy.network) && sameId(o.asset, buy.asset) && sameId(o.pay_to, buy.pay_to)) ? "not_a_current_offer"
    : changes.some((t) => buy.bought_at_ms <= t) ? "older_than_last_change" : "ok";
  return PARTS.map((part): Step => {
    const reason = reasons[part];
    if (reason === "ok") return { part, state: "done", reason };
    if (reason === "unread") return { part, state: "unread", reason };
    if (reason === "not_open" || reason === "skipped" || reason === "takes_no_new_shops") return { part, state: "not_open", reason };
    return part !== "terms" && reasons.terms !== "ok" ? { part, state: "blocked", reason: "needs_terms" } : { part, state: "todo", reason };
  });
}

/** In place of a part that cannot be copied. No check accepts it, so the part is refused by its own name. */
const UNREADABLE = Symbol("unreadable");

/** Each part is read once. */
function copyOf(input: unknown): unknown {
  if (!isObject(input)) return input;
  return Object.fromEntries(Object.entries(input).map(([part, value]) => {
    try {
      return [part, structuredClone(value)];
    } catch {
      return [part, UNREADABLE];
    }
  }));
}

/**
 * Where one shop is in its setup, and the one thing to do next. It reads no network, database, clock or environment.
 * It is done only when every part that is open and was not skipped is done, and the last purchase came after the last change of those parts.
 */
export function sellerSetup(input: unknown): SellerSetupResult {
  try {
    const copy: unknown = copyOf(input);
    const problems = problemsOf(copy);
    if (problems.length > 0) return { ok: false, problems };
    const steps = stepsOf(copy as SellerSetupInput);
    // A part that was not read must not hide one that the shop can do now. Unread terms leave every open part blocked, so they still come first.
    const open = steps.find((s) => s.state === "todo") ?? steps.find((s) => s.state === "unread");
    return { ok: true, steps, next: open ? { part: open.part, action: open.state === "unread" ? "read_again" : "do" } : { done: true } };
  } catch {
    return { ok: false, problems: ["input"] };
  }
}
