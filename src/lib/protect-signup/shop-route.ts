import { displayableKeys } from "@/lib/protect-terms/match";
import { parseProtectShopPriceUsd, PROTECT_SHOP_PRICE_RANGE_MSG } from "@/lib/protect-signup/shop-price";
import { getAddress, isAddress } from "viem";

const PATH_MAX = 2048;

const RESERVED_SHOP_PATHS = new Set(["/healthz", "/.well-known/vet402-protect.json"]);

export function suggestedProtectShopPath(path: string): string {
  try {
    return new URL(`https://shop.invalid${path.trim()}`).pathname;
  } catch {
    return "";
  }
}

function shopPathMatchesCanonical(path: string): boolean {
  if (RESERVED_SHOP_PATHS.has(path)) return false;
  try {
    return new URL(`https://shop.invalid${path}`).pathname === path;
  } catch {
    return false;
  }
}

export type ProtectShopRouteInput = {
  method: "GET" | "POST";
  path: string;
  keys: string[];
  priceUsd: string;
  upstreamUrl: string;
  require?: string[];
};

export const PROTECT_SHOP_MAX_ROUTES = 20;

export function parseProtectShopPayTo(raw: string): { ok: true; value: string } | { ok: false } {
  const s = raw.trim();
  if (s === "0x" + "0".repeat(40)) return { ok: false };
  if (s === s.toLowerCase()) {
    if (!isAddress(s)) return { ok: false };
    return { ok: true, value: getAddress(s) };
  }
  if (!isAddress(s, { strict: true })) return { ok: false };
  try {
    return { ok: true, value: getAddress(s) };
  } catch {
    return { ok: false };
  }
}

export function parseProtectShopPath(path: string): boolean {
  const p = path.trim();
  if (!p.startsWith("/") || p.length > PATH_MAX) return false;
  if (/[\s?#*:]/.test(p)) return false;
  return shopPathMatchesCanonical(p);
}

export function parseProtectShopUpstreamUrl(url: string, shopOrigin: string): boolean {
  const raw = url.trim();
  if (/[?#]/.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const seller = new URL(shopOrigin);
    if (u.host === seller.host) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseProtectShopRoute(body: unknown, shopOrigin: string):
  | { ok: true; value: ProtectShopRouteInput }
  | { ok: false; error: "keys" | "duplicate_keys" | "price" | "upstream" | "bad" } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "bad" };
  const o = body as Record<string, unknown>;
  const methodRaw = typeof o.method === "string" ? o.method.trim().toUpperCase() : "";
  if (methodRaw !== "GET" && methodRaw !== "POST") return { ok: false, error: "bad" };
  const path = typeof o.path === "string" ? o.path.trim() : "";
  if (!parseProtectShopPath(path)) return { ok: false, error: "bad" };
  let keys: string[];
  if (Array.isArray(o.keys)) {
    if (!o.keys.every((k) => typeof k === "string")) return { ok: false, error: "bad" };
    keys = o.keys.map((k) => k.trim()).filter(Boolean);
  } else if (typeof o.keys === "string") {
    keys = o.keys
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
  } else {
    return { ok: false, error: "bad" };
  }
  if (keys.length === 0 || !displayableKeys(keys)) return { ok: false, error: "keys" };
  if (new Set(keys).size !== keys.length) return { ok: false, error: "duplicate_keys" };
  const priceUsd = typeof o.priceUsd === "string" ? o.priceUsd.trim() : "";
  try {
    parseProtectShopPriceUsd(priceUsd);
  } catch (e) {
    if (e instanceof Error && e.message === "priceUsd out of range") return { ok: false, error: "price" };
    return { ok: false, error: "bad" };
  }
  const upstreamUrl = typeof o.upstreamUrl === "string" ? o.upstreamUrl.trim() : "";
  if (!parseProtectShopUpstreamUrl(upstreamUrl, shopOrigin)) return { ok: false, error: "upstream" };
  let require: string[] | undefined;
  if (o.require !== undefined) {
    if (!Array.isArray(o.require) || !o.require.every((k) => typeof k === "string")) return { ok: false, error: "bad" };
    require = o.require.map((k) => k.trim()).filter(Boolean);
    if (require.length === 0) require = undefined;
    else if (!displayableKeys(require)) return { ok: false, error: "keys" };
  }
  return {
    ok: true,
    value: {
      method: methodRaw,
      path,
      keys,
      priceUsd,
      upstreamUrl,
      ...(require ? { require } : {}),
    },
  };
}

export function parseProtectShopRoutes(raw: unknown, shopOrigin: string):
  | { ok: true; value: ProtectShopRouteInput[] }
  | { ok: false; error: "keys" | "duplicate_keys" | "price" | "upstream" | "bad" | "duplicate" } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > PROTECT_SHOP_MAX_ROUTES) {
    return { ok: false, error: "bad" };
  }
  const value: ProtectShopRouteInput[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const one = parseProtectShopRoute(item, shopOrigin);
    if (!one.ok) return one;
    const sig = `${one.value.method}\0${one.value.path}`;
    if (seen.has(sig)) return { ok: false, error: "duplicate" };
    seen.add(sig);
    value.push(one.value);
  }
  return { ok: true, value };
}

export { PROTECT_SHOP_PRICE_RANGE_MSG };