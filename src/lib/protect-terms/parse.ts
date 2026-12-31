// Wire JSON for GET …/protect/seller-terms → internal ProtectTerms. No other module parses this shape.
import { toCaip2 } from "@/lib/observatory/chains";
import { snapshotPublicKeyFromEnv, verifySnapshotEd25519 } from "@/lib/protect/snapshot-signature";
import { displayableKeys } from "./match";
import type { ProtectTerms, ProtectTermsItem, ProtectTermsOffer } from "./match";

export const PROTECT_SELLER_TERMS_TYPE = "protect_seller_terms.v1";
export const PROTECT_TERMS_WIRE_MAX_BYTES = 1024 * 1024;
export const PROTECT_TERMS_AS_OF_SKEW_SECONDS = 300;

const ORIGIN_RE = /^https:\/\/[a-zA-Z0-9.-]+$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const UNITS_RE = /^(0|[1-9][0-9]{0,38})$/;
const PATH_BAD = /[*:{]/;

export type DroppedCounts = Record<string, number>;

export type ParseProtectSellerTermsResult =
  | { ok: true; terms: ProtectTerms; acceptingNew: boolean; dropped: DroppedCounts }
  | { ok: false; reason: string; dropped: DroppedCounts };

function bump(dropped: DroppedCounts, code: string): void {
  dropped[code] = (dropped[code] ?? 0) + 1;
}

function textField(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseOffer(raw: unknown, dropped: DroppedCounts): ProtectTermsOffer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    bump(dropped, "offer_shape");
    return null;
  }
  const o = raw as Record<string, unknown>;
  const network = textField(o.network);
  const token = textField(o.token)?.toLowerCase() ?? null;
  const orderMin = textField(o.order_min);
  const orderMax = textField(o.order_max);
  const reclaim = o.payer_can_reclaim_after_seconds_max;
  if (!network || !token || !orderMin || !orderMax || !Number.isInteger(reclaim)) {
    bump(dropped, "offer_shape");
    return null;
  }
  if (!UNITS_RE.test(orderMin) || !UNITS_RE.test(orderMax)) {
    bump(dropped, "offer_amount");
    return null;
  }
  if (!ADDR_RE.test(token)) {
    bump(dropped, "offer_token");
    return null;
  }
  const net = toCaip2(network) ?? network;
  return {
    network: net,
    token,
    orderMin,
    orderMax,
    payerCanReclaimAfterSecondsMax: reclaim as number,
  };
}

function parseItem(raw: unknown, dropped: DroppedCounts): ProtectTermsItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    bump(dropped, "item_shape");
    return null;
  }
  const o = raw as Record<string, unknown>;
  const origin = textField(o.origin);
  const method = textField(o.method)?.toUpperCase() ?? null;
  const path = textField(o.path);
  const declarationHash = textField(o.declaration_hash)?.toLowerCase() ?? null;
  const status = textField(o.status);
  const termsSince = o.terms_since;
  if (!origin || !method || path === null || !declarationHash || status !== "active" || !Number.isInteger(termsSince)) {
    bump(dropped, "item_shape");
    return null;
  }
  if (!ORIGIN_RE.test(origin) || PATH_BAD.test(path) || path.length === 0) {
    bump(dropped, "item_route");
    return null;
  }
  if (!HASH_RE.test(declarationHash)) {
    bump(dropped, "item_hash");
    return null;
  }
  if (!Array.isArray(o.required_keys)) {
    bump(dropped, "item_keys");
    return null;
  }
  const requiredKeys: string[] = [];
  for (const k of o.required_keys) {
    if (typeof k !== "string") {
      bump(dropped, "item_keys");
      return null;
    }
    requiredKeys.push(k);
  }
  if (requiredKeys.length === 0 || !displayableKeys(requiredKeys)) {
    bump(dropped, "item_keys");
    return null;
  }
  if (!Array.isArray(o.offers)) {
    bump(dropped, "item_offers");
    return null;
  }
  const offers: ProtectTermsOffer[] = [];
  const seenOffer = new Set<string>();
  for (const off of o.offers) {
    const parsed = parseOffer(off, dropped);
    if (!parsed) continue;
    const key = `${parsed.network}\0${parsed.token}`;
    if (seenOffer.has(key)) {
      bump(dropped, "offer_duplicate");
      continue;
    }
    seenOffer.add(key);
    offers.push(parsed);
  }
  if (offers.length === 0) {
    bump(dropped, "item_offers");
    return null;
  }
  return {
    origin,
    method,
    path,
    declarationHash,
    requiredKeys,
    termsSince: termsSince as number,
    offers,
  };
}

/**
 * Verify signature and shape. `nowSec` is unix seconds for as_of / valid_until checks.
 */
export function parseProtectSellerTerms(json: unknown, nowSec: number): ParseProtectSellerTermsResult {
  const dropped: DroppedCounts = {};
  const pub = snapshotPublicKeyFromEnv();
  if (!pub) return { ok: false, reason: "unconfigured", dropped };
  if (!verifySnapshotEd25519(json, pub)) return { ok: false, reason: "signature", dropped };
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { ok: false, reason: "shape", dropped };
  const o = json as Record<string, unknown>;
  if (o.type !== PROTECT_SELLER_TERMS_TYPE) return { ok: false, reason: "type", dropped };
  if (o.environment !== "mainnet") return { ok: false, reason: "environment", dropped };
  if (!Number.isInteger(o.as_of) || !Number.isInteger(o.valid_until) || typeof o.accepting_new !== "boolean") {
    return { ok: false, reason: "shape", dropped };
  }
  const asOf = o.as_of as number;
  const validUntil = o.valid_until as number;
  if (Math.abs(nowSec - asOf) > PROTECT_TERMS_AS_OF_SKEW_SECONDS) return { ok: false, reason: "as_of_skew", dropped };
  if (validUntil !== asOf + 1200) return { ok: false, reason: "valid_until", dropped };
  if (validUntil < nowSec) return { ok: false, reason: "expired", dropped };
  if (!Array.isArray(o.items)) return { ok: false, reason: "shape", dropped };

  const acceptingNew = o.accepting_new as boolean;
  if (!acceptingNew && o.items.length > 0) return { ok: false, reason: "accepting_new", dropped };

  const items: ProtectTermsItem[] = [];
  const seenRoute = new Set<string>();
  for (const raw of o.items) {
    const item = parseItem(raw, dropped);
    if (!item) continue;
    const route = `${item.origin.toLowerCase()}\0${item.method}\0${item.path}`;
    if (seenRoute.has(route)) {
      bump(dropped, "item_duplicate");
      continue;
    }
    seenRoute.add(route);
    items.push({ ...item, origin: item.origin.toLowerCase() });
  }

  if (acceptingNew && items.length === 0 && o.items.length > 0) {
    return { ok: false, reason: "all_items_dropped", dropped };
  }

  return {
    ok: true,
    acceptingNew,
    dropped,
    terms: { asOf, validUntil, items },
  };
}