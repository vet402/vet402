import { isPublicHostUrl } from "@/lib/net/safe-fetch";
import { sellerSetup, type Offer, type SellerSetupInput, type SellerSetupResult } from "@/lib/seller-setup/plan";

type Terms = Exclude<SellerSetupInput["terms"], "unread">;

export type GatherTerms = "unread" | Omit<Terms, "changed_at_ms">;
export type GatherHistory =
  | "unread"
  | {
      test_buy: SellerSetupInput["test_buy"];
      /** When these offers were first seen as they are now. Null when no record before this read shows them as the latest. */
      terms_changed_at_ms: number | null;
    };

export type GatherDeps = {
  readTerms: (url: string, method: string) => Promise<GatherTerms>;
  readRegistration: (url: string, method: string) => Promise<SellerSetupInput["protect"]>;
  receiptsOpen: () => boolean;
  readReceipts: (url: string, method: string) => Promise<SellerSetupInput["receipts"]>;
  invoicesOpen: () => boolean;
  readInvoicePage: (url: string, method: string) => Promise<SellerSetupInput["invoices"]>;
  readHistory: (url: string, method: string, offers: readonly Offer[] | null) => Promise<GatherHistory>;
  nowMs: () => number;
};

export type GatherSellerSetupInput = { url: string; method: string; skip?: SellerSetupInput["skip"] };
export type GatherSellerSetupResult =
  | { ok: false; problems: string[] }
  | { ok: true; input: SellerSetupInput; plan: SellerSetupResult };

const PARTS = new Set(["terms", "protect", "receipts", "invoices", "test_buy"]);
const METHODS = new Set(["GET", "POST"]);
const PROBLEM_CODE = /^[a-z][a-z0-9_]{0,63}$/;

function targetProblems(url: unknown, method: unknown): string[] {
  // isPublicHostUrl refuses a user name or password in the URL.
  const urlOk = typeof url === "string" && isPublicHostUrl(url) && new URL(url).protocol === "https:";
  const methodOk = typeof method === "string" && METHODS.has(method.toUpperCase());
  return [...(methodOk ? [] : ["method"]), ...(urlOk ? [] : ["url"])];
}

/** A reader that throws, also before it returns a promise, is unread. The error text is dropped. */
async function part<T>(read: () => Promise<T> | T): Promise<T | "unread"> {
  try {
    return (await read()) ?? "unread";
  } catch {
    return "unread";
  }
}

/**
 * The named fields of what a reader returned, or null when one has another type. Nothing else a reader returned goes on,
 * because it may hold text that a seller wrote.
 */
type Kind = "string" | "string?" | "boolean" | "ms" | "ms?";
function named<T>(raw: unknown, fields: { [K in keyof T]: Kind }): T | null {
  if (typeof raw !== "object" || raw === null) return null;
  const out: Record<string, unknown> = {};
  for (const [k, kind] of Object.entries(fields) as [string, Kind][]) {
    const v = (raw as Record<string, unknown>)[k];
    const ok = (kind.endsWith("?") && v === null) || (kind.startsWith("ms") ? Number.isSafeInteger(v) : typeof v === kind.replace("?", ""));
    if (!ok) return null;
    out[k] = v;
  }
  return out as T;
}

type Shape<P extends "protect" | "receipts" | "invoices"> = Extract<SellerSetupInput[P], object>;
const PROTECT: { [K in keyof Shape<"protect">]: Kind } = { registered: "boolean", takes_new: "boolean", pay_to: "string?", network: "string?", changed_at_ms: "ms" };
const RECEIPTS: { [K in keyof Shape<"receipts">]: Kind } = { issued: "boolean", changed_at_ms: "ms" };
const INVOICES: { [K in keyof Shape<"invoices">]: Kind } = { page_url: "string?", changed_at_ms: "ms" };
const OFFER: { [K in keyof Offer]: Kind } = { network: "string", asset: "string", pay_to: "string", amount: "string" };
type TestBuy = Extract<SellerSetupInput["test_buy"], object>;
const TEST_BUY: { [K in keyof TestBuy]: Kind } = { network: "string", asset: "string", pay_to: "string", delivered: "boolean", bought_at_ms: "ms" };

const orNotOpen = <T>(raw: unknown, fields: { [K in keyof T]: Kind }): T | "unread" | "not_open" =>
  raw === "not_open" ? raw : named<T>(raw, fields) ?? "unread";

function readableTerms(raw: GatherTerms): Exclude<GatherTerms, "unread"> | null {
  if (typeof raw !== "object" || !Array.isArray(raw.offers) || !Array.isArray(raw.problems)) return null;
  const offers = raw.offers.map((o) => named<Offer>(o, OFFER));
  // A seller writes the 402. Only fixed codes go on.
  const problems = raw.problems.map((p) => (typeof p === "string" && PROBLEM_CODE.test(p) ? p : "other_problem"));
  return offers.every((o) => o !== null) ? { problems, offers } : null;
}

function readableHistory(raw: unknown): Exclude<GatherHistory, "unread"> | null {
  const time = named<{ terms_changed_at_ms: number | null }>(raw, { terms_changed_at_ms: "ms?" });
  if (time === null) return null;
  const buy = (raw as { test_buy?: unknown }).test_buy;
  return { ...time, test_buy: buy === null ? null : named<TestBuy>(buy, TEST_BUY) ?? "unread" };
}

/**
 * The input of sellerSetup for one URL and method, from what each reader returns.
 * Reads that do not need each other run at once. A part that fails or has another shape is unread, and the rest stays.
 * When the history is unread, the terms are unread too, because their time comes from it.
 */
export async function gatherSellerSetup(target: GatherSellerSetupInput, deps: GatherDeps): Promise<GatherSellerSetupResult> {
  const problems = targetProblems(target?.url, target?.method);
  if (problems.length > 0) return { ok: false, problems };
  const url = target.url;
  const m = target.method.toUpperCase();

  const termsRead = part(() => deps.readTerms(url, m)).then(readableTerms);
  const [terms, history, protect, receipts, invoices] = await Promise.all([
    termsRead,
    termsRead.then((t) => part(() => deps.readHistory(url, m, t && t.offers))),
    part(() => deps.readRegistration(url, m)),
    part(() => (deps.receiptsOpen() ? deps.readReceipts(url, m) : ("not_open" as const))),
    part(() => (deps.invoicesOpen() ? deps.readInvoicePage(url, m) : ("not_open" as const))),
  ]);

  // Read last: a time a reader returned is never after it.
  const now = await part(() => deps.nowMs());
  if (!Number.isSafeInteger(now)) return { ok: false, problems: ["now"] };
  const now_ms = now as number;
  const known = readableHistory(history);
  const input: SellerSetupInput = {
    now_ms,
    terms: terms && known
      ? {
          ...terms,
          // No earlier record has these offers, so this read is the first one that saw them.
          changed_at_ms: known.terms_changed_at_ms ?? now_ms,
        }
      : "unread",
    protect: orNotOpen<Shape<"protect">>(protect, PROTECT),
    receipts: orNotOpen<Shape<"receipts">>(receipts, RECEIPTS),
    invoices: orNotOpen<Shape<"invoices">>(invoices, INVOICES),
    test_buy: known ? known.test_buy : "unread",
    ...(target.skip === undefined ? {} : { skip: target.skip }),
  };

  const plan = sellerSetup(input);
  if (plan.ok) return { ok: true, input, plan };
  // sellerSetup names each part it refused. Those were read and cannot be used, so they are unread.
  const refused = plan.problems.filter((p) => PARTS.has(p));
  const kept: SellerSetupInput = { ...input, ...Object.fromEntries(refused.map((p) => [p, "unread"])) };
  return { ok: true, input: kept, plan: sellerSetup(kept) };
}
