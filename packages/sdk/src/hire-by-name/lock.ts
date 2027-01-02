import { createHash } from "node:crypto";

export type Offer = {
  canonical_id: string;
  url: string;
  network: string;
  asset: string;
  pay_to: string;
};

export type Binding = {
  kind: "host" | "erc8004";
  canonical_id: string;
  url: string;
  network: string;
  asset: string;
  pay_to: string;
  content_hash: string;
};

export type RecheckFailReason = "binding_unreadable" | "payee_changed" | "binding_changed";

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDR = /^0x0+$/i;
const NET_RE = /^eip155:(0|[1-9][0-9]*)$/;

export function contentHash(offer: Pick<Offer, "canonical_id" | "url" | "network" | "asset" | "pay_to">): string {
  const payload = JSON.stringify([
    "vet402.hire.v1",
    offer.canonical_id,
    offer.url,
    offer.network,
    offer.asset.toLowerCase(),
    offer.pay_to.toLowerCase(),
  ]);
  return `0x${createHash("sha256").update(payload, "utf8").digest("hex")}`;
}

export const addrEq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The host of an https URL that a URL parser reads exactly as written, on the default port. Anything else is null. */
export function httpsHost(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "" || url.includes("#")) return null;
    return u.href === url || (u.pathname === "/" && u.search === "" && u.href === `${url}/`) ? u.hostname : null;
  } catch {
    return null;
  }
}

/** Why an offer cannot be used: there is none, its URL is not plain https, or a field is wrong. */
export type OfferProblem = "absent" | "url" | "fields";

/** Reads each field once into a plain object. */
export function inspectOffer(raw: unknown): Offer | OfferProblem {
  try {
    if (raw === null || raw === undefined) return "absent";
    if (typeof raw !== "object" || Array.isArray(raw)) return "fields";
    const { canonical_id, url, network, asset, pay_to } = raw as Record<string, unknown>;
    if (typeof canonical_id !== "string" || typeof url !== "string" || typeof network !== "string" || typeof asset !== "string" || typeof pay_to !== "string") return "fields";
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || url.includes("#")) return "url";
    if (httpsHost(url) === null || !NET_RE.test(network) || !ADDR_RE.test(asset) || !ADDR_RE.test(pay_to) || ZERO_ADDR.test(asset) || ZERO_ADDR.test(pay_to)) return "fields";
    return { canonical_id, url, network, asset, pay_to };
  } catch {
    return "fields";
  }
}

export function readOffer(raw: unknown): Offer | null {
  const offer = inspectOffer(raw);
  return typeof offer === "string" ? null : offer;
}

function readBinding(raw: unknown): Binding | null {
  const offer = readOffer(raw);
  if (offer === null) return null;
  try {
    const { kind, content_hash } = raw as Record<string, unknown>;
    if ((kind !== "host" && kind !== "erc8004") || !offer.canonical_id.startsWith(`${kind}:`) || typeof content_hash !== "string" || !/^0x[0-9a-f]{64}$/.test(content_hash)) return null;
    return { kind, ...offer, content_hash };
  } catch {
    return null;
  }
}

/** Reads the offer again right before paying. Any difference from the locked binding stops the payment. */
export function recheck(rawBinding: unknown, rawLive: unknown): { ok: true } | { ok: false; reason: RecheckFailReason } {
  const binding = readBinding(rawBinding);
  const live = readOffer(rawLive);
  if (binding === null || live === null) return { ok: false, reason: "binding_unreadable" };
  if (binding.content_hash !== contentHash(binding)) return { ok: false, reason: "binding_changed" };
  if (!addrEq(binding.pay_to, live.pay_to)) return { ok: false, reason: "payee_changed" };
  return binding.content_hash === contentHash(live) ? { ok: true } : { ok: false, reason: "binding_changed" };
}
