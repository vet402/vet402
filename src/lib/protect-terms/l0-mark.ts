// The short note an L0 row keeps about the vet402-protect extension of a 402 (raw_response_meta.protect).
// It holds what the 402 said: the auth-capture offers, and the origin and declaration hash in the extension.
// It takes no part in the L0 verdict, and no public answer carries it (src/lib/demo/verify.ts drops it).
import { toCaip2 } from "@/lib/observatory/chains";

export const PROTECT_EXTENSION = "vet402-protect";
export const PROTECT_MARK_MAX_OFFERS = 4;

export type ProtectMarkOffer = { network: string; asset: string; amount: string };
export type ProtectMark = { offers: ProtectMarkOffer[]; origin: string; declaration_hash: string };

const NETWORK_RE = /^[a-z0-9-]{3,8}:[-_a-zA-Z0-9]{1,32}$/;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const HASH_RE = /^0x[0-9a-f]{64}$/;
const AMOUNT_RE = /^(0|[1-9][0-9]{0,38})$/;
const HOST_ORIGIN_RE = /^https:\/\/(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

const lower = (v: unknown): string | null => (typeof v === "string" ? v.toLowerCase() : null);

/** `https://<lower-case host>` with no path, port or user info. */
export function isHostOrigin(v: unknown): v is string {
  return typeof v === "string" && HOST_ORIGIN_RE.test(v);
}

function readOffer(raw: unknown): ProtectMarkOffer | null {
  const rec = asRecord(raw);
  const network = toCaip2(rec?.network);
  const asset = lower(rec?.asset);
  // v1 names the amount maxAmountRequired, as in parseChallenge.
  const amount = typeof rec?.amount === "string" ? rec.amount : rec?.maxAmountRequired;
  if (network === null || !NETWORK_RE.test(network)) return null;
  if (asset === null || !ADDRESS_RE.test(asset)) return null;
  if (typeof amount !== "string" || !AMOUNT_RE.test(amount)) return null;
  return { network, asset, amount };
}

function markOf(offersRaw: unknown[], originRaw: unknown, hashRaw: unknown): ProtectMark | null {
  const hash = lower(hashRaw);
  if (!isHostOrigin(originRaw) || hash === null || !HASH_RE.test(hash)) return null;
  const offers: ProtectMarkOffer[] = [];
  for (const raw of offersRaw.slice(0, PROTECT_MARK_MAX_OFFERS)) {
    const offer = readOffer(raw);
    if (!offer) return null;
    offers.push(offer);
  }
  return offers.length > 0 ? { offers, origin: originRaw, declaration_hash: hash } : null;
}

/** The note for one decoded 402 document, or null when the extension or an auth-capture offer is missing or not of the expected form. */
export function protectMarkOf(document: unknown): ProtectMark | null {
  const doc = asRecord(document);
  const message = asRecord(asRecord(asRecord(doc?.extensions)?.[PROTECT_EXTENSION])?.message);
  if (!doc || !message || !Array.isArray(doc.accepts)) return null;
  const offers = doc.accepts.filter((a) => asRecord(a)?.scheme === "auth-capture");
  return markOf(offers, message.origin, message.declarationHash);
}

/** Reads a stored note back. The same checks as when it was written, because the column is plain JSON. */
export function readProtectMark(stored: unknown): ProtectMark | null {
  const rec = asRecord(stored);
  return rec && Array.isArray(rec.offers) ? markOf(rec.offers, rec.origin, rec.declaration_hash) : null;
}
