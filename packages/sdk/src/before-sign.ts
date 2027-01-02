/**
 * `vet402BeforeSign(client, http)`: one line that asks vet402 about the URL the caller called, before the wallet signs.
 *
 * `@x402/fetch` and `@x402/axios` (2.23.0 and later) tell `http.onPaymentRequired` which URL answered with the 402,
 * then pass the same 402 object to `client.createPaymentPayload`. That object is the key here, so calls that run at
 * the same time on one client each keep their own URL. Only the last URL of a redirect is handed over, so use a fetch
 * with `redirect: "error"` (axios: `maxRedirects: 0`).
 *
 * The record of the called URL decides. The URL written in the 402 and a vet402 record link in it are hints: they are
 * read only when vet402 does not list the called URL, and they can stop a payment, never allow one.
 * Nothing here is imported from another payment package, and nothing is signed.
 */
import {
  fitsPresign,
  isListableUrl,
  notLookedUp,
  presignSettings,
  readPresign,
  termsOf,
  termsTooLarge,
  throwIfAborted,
  withinUnboughtLimit,
  type Vet402BeforePaymentContext,
  type Vet402BeforePaymentDecision,
  type Vet402BeforePaymentHookOptions,
} from "./before-payment.js";
import { urlForVet402Lookup, vet402SkipsResourceLookup } from "./vet402-resource-check.js";

/** The part of `x402Client` (`@x402/core`) that is used here. */
export type Vet402SigningClient = {
  onBeforePaymentCreation(hook: (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | void>): unknown;
};

/** The part of `x402HTTPClient` (`@x402/core`) that is used here. */
export type Vet402HttpClient = {
  onPaymentRequired(hook: (ctx: { paymentRequired?: unknown; requestUrl?: unknown }) => Promise<void>): unknown;
};

const RECORD_LINK_PATH = "/api/badge/listing";
const MAX_LINKS = 4;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Host and path, so that http and https, a query and a last slash do not make two addresses. */
function addressOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  return `${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

/** The URL the seller wrote: x402 v2 `resource.url`, or v1 `resource` on the selected accept. */
function statedUrlOf(ctx: Vet402BeforePaymentContext): string | null {
  const top = isObject(ctx.paymentRequired) ? ctx.paymentRequired.resource : undefined;
  const selected: unknown = ctx.selectedRequirements;
  const candidates = [top, isObject(top) ? top.url : undefined, isObject(selected) ? selected.resource : undefined];
  return candidates.find((v): v is string => typeof v === "string" && v.trim() !== "") ?? null;
}

/** Listings of the called address named by a `reviews` link to vet402.com. Any other link is left out. */
function linkedListings(paymentRequired: unknown, calledAddress: string | null): string[] {
  const extensions = isObject(paymentRequired) ? paymentRequired.extensions : undefined;
  const reviews = isObject(extensions) ? extensions.reviews : undefined;
  const info = isObject(reviews) ? reviews.info : undefined;
  const providers = isObject(info) && Array.isArray(info.providers) ? info.providers.slice(0, MAX_LINKS) : [];
  const found: string[] = [];
  for (const p of providers) {
    if (!isObject(p) || p.provider !== "vet402.com" || typeof p.read !== "string" || !URL.canParse(p.read)) continue;
    const link = new URL(p.read);
    if (link.origin !== "https://vet402.com" || link.username !== "" || link.password !== "") continue;
    const target = link.pathname === RECORD_LINK_PATH ? link.searchParams.get("url") : null;
    if (target !== null && calledAddress !== null && addressOf(target) === calledAddress) found.push(target);
  }
  return found;
}

const stop = (reason: string): Vet402BeforePaymentDecision => ({ abort: true, reason });

/**
 * Asks vet402 about the called URL before each signature of `client`. Returns `http`: pass that one to
 * `wrapFetchWithPayment` or `wrapAxiosWithPayment`. A 402 whose called URL was not handed over is not signed.
 * Pass a fetch with `redirect: "error"` to the wrapper (axios: `maxRedirects: 0`). Only the last URL of a redirect is
 * handed over.
 */
export function vet402BeforeSign<H extends Vet402HttpClient>(
  client: Vet402SigningClient,
  http: H,
  options: Vet402BeforePaymentHookOptions = {},
): H {
  if (typeof client?.onBeforePaymentCreation !== "function" || typeof http?.onPaymentRequired !== "function") {
    throw new TypeError("vet402BeforeSign(client, http) needs an x402Client and its x402HTTPClient, from @x402/fetch or @x402/axios 2.23.0 or later");
  }
  const settings = presignSettings(options);
  // Null: one 402 object came with two URLs, so neither can be trusted to be the one being paid.
  const called = new WeakMap<object, string | null>();

  http.onPaymentRequired(async (ctx) => {
    const { paymentRequired, requestUrl } = ctx;
    if (typeof paymentRequired !== "object" || paymentRequired === null) return;
    if (typeof requestUrl !== "string" || requestUrl === "") return;
    const before = called.get(paymentRequired);
    called.set(paymentRequired, before === undefined || before === requestUrl ? requestUrl : null);
  });

  client.onBeforePaymentCreation(async (ctx) => {
    throwIfAborted(settings.signal);
    const { paymentRequired, selectedRequirements } = ctx;
    const requestUrl = isObject(paymentRequired) ? called.get(paymentRequired) : undefined;
    if (typeof requestUrl !== "string") {
      return stop("vet402 did not get the URL you called (request_url_missing). Pass the http client that vet402BeforeSign returns to @x402/fetch or @x402/axios 2.23.0 or later");
    }

    const lookupUrl = urlForVet402Lookup(requestUrl);
    if (vet402SkipsResourceLookup(requestUrl, settings.apiBase) || !isListableUrl(lookupUrl)) {
      return withinUnboughtLimit(settings, ctx, { decision: notLookedUp(settings, "url_not_looked_up"), confirmed: false });
    }
    const terms = termsOf(paymentRequired, selectedRequirements);
    if (!fitsPresign(terms)) return termsTooLarge();
    const own = await readPresign(settings, terms, lookupUrl, selectedRequirements);
    if (own.decision !== undefined) return own.decision;

    const stated = statedUrlOf(ctx);
    const calledAddress = addressOf(lookupUrl);
    if (stated !== null && addressOf(stated) !== calledAddress && !own.termsMatched && settings.onUnknown === "refuse") {
      return stop("The 402 names another URL than the one you called (resource_url_mismatch). See https://vet402.com/x402/check-a-seller");
    }
    if (!own.unlisted) return withinUnboughtLimit(settings, ctx, own);

    let confirmed = own.confirmed;
    const seen = new Set([lookupUrl]);
    for (const hint of [...linkedListings(paymentRequired, calledAddress), ...(stated === null ? [] : [stated])]) {
      if (vet402SkipsResourceLookup(hint, settings.apiBase)) continue;
      const url = urlForVet402Lookup(hint);
      if (seen.has(url) || !isListableUrl(url)) continue;
      seen.add(url);
      const other = await readPresign(settings, terms, url, selectedRequirements);
      if (other.decision !== undefined) return other.decision;
      // The same offer, recipient included, has a matching record under the URL that the 402 names.
      confirmed ||= other.confirmed;
    }
    return withinUnboughtLimit(settings, ctx, { decision: own.decision, confirmed });
  });
  return http;
}
