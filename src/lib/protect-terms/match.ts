// Whether the vet402 Protect terms on record fit one listing. A pure function: it reads no database and no clock.
// It runs after the verdict and never feeds it.
import { BASE_USDC_ADDRESS } from "@/lib/chain/config";
import { canonicalUrl } from "@/lib/ids/canonical";
import { toCaip2 } from "@/lib/observatory/chains";
import { isHostOrigin, readProtectMark } from "./l0-mark";

export type ProtectTermsOffer = {
  network: string;
  token: string;
  /** Base units, decimal strings. */
  orderMin: string;
  orderMax: string;
  payerCanReclaimAfterSecondsMax: number;
};

export type ProtectTermsItem = {
  /** `https://<host>` */
  origin: string;
  method: string;
  path: string;
  declarationHash: string;
  requiredKeys: readonly string[];
  /** Unix seconds. */
  termsSince: number;
  offers: readonly ProtectTermsOffer[];
};

/** Times are unix seconds. */
export type ProtectTerms = { asOf: number; validUntil: number; items: readonly ProtectTermsItem[] };

export type OriginTrust = "ALLOW" | "WARN" | "BLOCK" | "UNKNOWN";

export type ProtectTermsQuery = {
  terms: ProtectTerms | null;
  /** The verdict of the seller's origin (trust-view.ts). null = it could not be read. */
  trust: OriginTrust | null;
  /** The listing the answer chose. */
  listing: { url: string; method: string | null };
  /** The latest L0 row of that listing. mark = raw_response_meta.protect. */
  probe: { probedAtMs: number; mark: unknown } | null;
  answer: { recommendation: string | null; notInCatalog: boolean; payToFlags: number; fullUrlNeeded: boolean };
  /** The network the caller asked for, if any. */
  askedNetwork?: string | null;
  nowMs: number;
};

export type ProtectTermsMatch = {
  network: string;
  orderMinUsdc: string;
  orderMaxUsdc: string;
  requiredKeys: string[];
  payerCanReclaimAfterSecondsMax: number;
  /** The older of the terms and the 402 vet402 read. */
  asOfMs: number;
};

export const PROTECT_NETWORK = "eip155:8453";
export const PROTECT_TOKEN = BASE_USDC_ADDRESS.toLowerCase();
export const PROTECT_RECLAIM_SECONDS = 3_600;
export const PROTECT_PROBE_MAX_AGE_MS = 48 * 3_600_000;
/** A CDN copy of an answer can be this old. */
export const PROTECT_TERMS_MIN_LEFT_SECONDS = 360;
/** 1 USDC, the highest order for an origin without a verdict. */
export const PROTECT_UNKNOWN_ORDER_MAX = 1_000_000n;

const KEY_RE = /^[A-Za-z0-9_.-]{1,40}$/;
const KEYS_MAX = 10;
const KEYS_JOINED_MAX = 120;
const UNITS_RE = /^(0|[1-9][0-9]{0,38})$/;

/** Key names are the seller's text, so an answer carries them only in this narrow form, whole or not at all. */
export function displayableKeys(keys: readonly string[]): boolean {
  return (
    keys.length > 0 && keys.length <= KEYS_MAX && keys.every((k) => KEY_RE.test(k)) && keys.join(", ").length <= KEYS_JOINED_MAX
  );
}

/** Base units of USDC (6 digits) as a decimal with at least 2 digits after the point. */
export function usdcText(units: bigint): string {
  const digits = units.toString().padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0{1,4}$/, "");
  return `${digits.slice(0, -6)}.${fraction}`;
}

/** Origin and path of a URL in canonical form, without the query. */
function placeOf(url: string): { origin: string; path: string } | null {
  const canonical = canonicalUrl(url);
  if (!canonical) return null;
  const u = new URL(canonical.url);
  return { origin: u.origin, path: u.pathname };
}

function samePlace(item: ProtectTermsItem, listing: { origin: string; path: string }): boolean {
  if (!isHostOrigin(item.origin) || !item.path.startsWith("/")) return false;
  const place = placeOf(`${item.origin}${item.path}`);
  return place !== null && place.origin === item.origin && place.origin === listing.origin && place.path === listing.path;
}

export function matchProtectTerms(q: ProtectTermsQuery): ProtectTermsMatch | null {
  const { terms, trust, probe, answer } = q;
  if (!terms || !probe) return null;

  const word = answer.recommendation;
  if (word !== null && word !== "ALLOW" && word !== "WARN") return null;
  if (answer.notInCatalog || answer.fullUrlNeeded || answer.payToFlags > 0) return null;
  if (trust !== "ALLOW" && trust !== "WARN" && trust !== "UNKNOWN") return null;
  if (q.askedNetwork && toCaip2(q.askedNetwork) !== PROTECT_NETWORK) return null;

  if (!(terms.validUntil * 1000 - q.nowMs >= PROTECT_TERMS_MIN_LEFT_SECONDS * 1000)) return null;
  if (!(q.nowMs - probe.probedAtMs <= PROTECT_PROBE_MAX_AGE_MS)) return null;

  const mark = readProtectMark(probe.mark);
  const listing = placeOf(q.listing.url);
  const method = q.listing.method?.toUpperCase();
  if (!mark || !listing || !method) return null;

  // One path can have more than one declaration. The 402 names the one in use.
  const item = terms.items.find(
    (i) =>
      i.declarationHash.toLowerCase() === mark.declaration_hash &&
      i.origin === mark.origin &&
      i.method.toUpperCase() === method &&
      samePlace(i, listing),
  );
  if (!item || !displayableKeys(item.requiredKeys)) return null;
  if (!(probe.probedAtMs > item.termsSince * 1000)) return null;

  const offer = item.offers.find(
    (o) =>
      o.network === PROTECT_NETWORK &&
      o.token.toLowerCase() === PROTECT_TOKEN &&
      o.payerCanReclaimAfterSecondsMax === PROTECT_RECLAIM_SECONDS,
  );
  if (!offer || !UNITS_RE.test(offer.orderMin) || !UNITS_RE.test(offer.orderMax)) return null;
  const min = BigInt(offer.orderMin);
  const listed = BigInt(offer.orderMax);
  const max = trust === "UNKNOWN" && listed > PROTECT_UNKNOWN_ORDER_MAX ? PROTECT_UNKNOWN_ORDER_MAX : listed;
  const fits = mark.offers.some(
    (o) => o.network === PROTECT_NETWORK && o.asset === PROTECT_TOKEN && BigInt(o.amount) >= min && BigInt(o.amount) <= max,
  );
  if (!fits) return null;

  return {
    network: PROTECT_NETWORK,
    orderMinUsdc: usdcText(min),
    orderMaxUsdc: usdcText(max),
    requiredKeys: [...item.requiredKeys],
    payerCanReclaimAfterSecondsMax: PROTECT_RECLAIM_SECONDS,
    asOfMs: Math.min(terms.asOf * 1000, probe.probedAtMs),
  };
}
