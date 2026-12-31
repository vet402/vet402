/** Mirrors protect-seller shop.json parsing for the signup page output (subset of keys). */

import { displayableKeys } from "@/lib/protect-terms/match";
import { isProtectSellerOrigin } from "@/lib/protect-signup/origin";
import { parseProtectShopPriceUsd } from "@/lib/protect-signup/shop-price";
import { parseProtectShopPath } from "@/lib/protect-signup/shop-route";
import { getAddress, isAddress } from "viem";

const TOP_KEYS = new Set(["origin", "payTo", "rpcUrlEnv", "routes"]);
const ROUTE_KEYS = new Set(["method", "path", "priceUsd", "keys", "require", "upstream"]);
const UPSTREAM_KEYS = new Set(["url"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function rejectUnknown(obj: Record<string, unknown>, allowed: Set<string>, where: string): string | null {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) return `unknown key ${where}.${k}`;
  }
  return null;
}

function mustString(v: unknown, where: string): string | null {
  if (typeof v !== "string") return `${where} must be a string`;
  return null;
}

function mustStringArray(v: unknown, where: string): string[] | string {
  if (!Array.isArray(v)) return `${where} must be an array`;
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] !== "string") return `${where}[${i}] must be a string`;
  }
  return v as string[];
}

function validatePayTo(raw: string): string | null {
  if (raw === "0x" + "0".repeat(40)) return "payTo must be a non-zero address";
  if (raw === raw.toLowerCase()) {
    if (!isAddress(raw)) return "payTo must be a non-zero address";
    return null;
  }
  if (!isAddress(raw, { strict: true })) return "payTo must be a non-zero address";
  try {
    getAddress(raw);
  } catch {
    return "payTo must be a non-zero address";
  }
  return null;
}

function parseUpstream(raw: unknown, where: string): { url: string } | string {
  if (!isPlainObject(raw)) return `${where} must be an object`;
  const unk = rejectUnknown(raw, UPSTREAM_KEYS, where);
  if (unk) return unk;
  const urlErr = mustString(raw.url, `${where}.url`);
  if (urlErr) return urlErr;
  const url = raw.url as string;
  if (/[?#]/.test(url)) return `${where}.url must not include query or fragment`;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return `${where}.url must be http or https`;
    if (u.username || u.password) return `${where}.url must not include credentials`;
  } catch {
    return `${where}.url must be a valid URL`;
  }
  return { url };
}

function parseRoute(raw: unknown, i: number, shopOrigin: string): Record<string, unknown> | string {
  const where = `routes[${i}]`;
  if (!isPlainObject(raw)) return `${where} must be an object`;
  const unk = rejectUnknown(raw, ROUTE_KEYS, where);
  if (unk) return unk;
  if (raw.method !== "GET" && raw.method !== "POST") return `${where}.method must be GET or POST`;
  const pathErr = mustString(raw.path, `${where}.path`);
  if (pathErr) return pathErr;
  const path = raw.path as string;
  if (!parseProtectShopPath(path)) return `${where}.path invalid`;
  const priceErr = mustString(raw.priceUsd, `${where}.priceUsd`);
  if (priceErr) return priceErr;
  try {
    parseProtectShopPriceUsd(raw.priceUsd as string);
  } catch (e) {
    return e instanceof Error ? e.message : `${where}.priceUsd invalid`;
  }
  const keys = mustStringArray(raw.keys, `${where}.keys`);
  if (typeof keys === "string") return keys;
  if (keys.length === 0) return `${where}.keys must be a non-empty array`;
  if (!displayableKeys(keys)) return `${where}.keys invalid`;
  if (new Set(keys).size !== keys.length) return `${where}.keys must not repeat`;
  let require: string[] | undefined;
  if (raw.require !== undefined) {
    const req = mustStringArray(raw.require, `${where}.require`);
    if (typeof req === "string") return req;
    if (req.length === 0) return `${where}.require must be a non-empty array`;
    if (!displayableKeys(req)) return `${where}.require invalid`;
    require = req;
  }
  if (raw.upstream === undefined) return `${where} must have upstream`;
  const upstream = parseUpstream(raw.upstream, `${where}.upstream`);
  if (typeof upstream === "string") return upstream;
  try {
    const u = new URL(upstream.url);
    const seller = new URL(shopOrigin);
    if (u.host === seller.host) return `${where}.upstream.url must not match shop host`;
  } catch {
    return `${where}.upstream.url invalid`;
  }
  return {
    method: raw.method,
    path,
    priceUsd: raw.priceUsd,
    keys,
    ...(require ? { require } : {}),
    upstream,
  };
}

/** Validates JSON text for a page-built shop file. Throws with the same messages as protect-seller. */
export function assertProtectShopFileJson(text: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("shop file must be valid JSON");
  }
  if (!isPlainObject(parsed)) throw new Error("shop file must be a JSON object");
  const unk = rejectUnknown(parsed, TOP_KEYS, "shop");
  if (unk) throw new Error(unk);
  const originErr = mustString(parsed.origin, "origin");
  if (originErr) throw new Error(originErr);
  const origin = parsed.origin as string;
  if (!isProtectSellerOrigin(origin)) throw new Error("origin must be https://<host>");
  const payToErr = mustString(parsed.payTo, "payTo");
  if (payToErr) throw new Error(payToErr);
  const payToFail = validatePayTo(parsed.payTo as string);
  if (payToFail) throw new Error(payToFail);
  const rpcErr = mustString(parsed.rpcUrlEnv, "rpcUrlEnv");
  if (rpcErr) throw new Error(rpcErr);
  if ((parsed.rpcUrlEnv as string) !== "BASE_RPC_URL") throw new Error("rpcUrlEnv must be BASE_RPC_URL");
  if (!Array.isArray(parsed.routes) || parsed.routes.length === 0) throw new Error("routes must be a non-empty array");
  if (parsed.routes.length > 20) throw new Error("routes max 20");
  const routes: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < parsed.routes.length; i++) {
    const row = parseRoute(parsed.routes[i], i, origin);
    if (typeof row === "string") throw new Error(row);
    const sig = `${row.method as string}\0${row.path as string}`;
    if (seen.has(sig)) throw new Error(`duplicate route ${row.method as string} ${row.path as string}`);
    seen.add(sig);
    routes.push(row);
  }
  void routes;
}