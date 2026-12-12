// 候補の呼び方。カタログの見本（extensions.bazaar.info.input）か、
// 呼び出し側が渡した「vet402 が実際に買ったときの要求」を載せる。
// 購入行の公開列はクエリ文字列も本文も持たない（ハッシュだけ）。402 の応答そのものと、支払いヘッダの中身は、ここでは取らない。
// 見本の値の採否は declared-input-rules と同じ: スカラーだけ、型の名前（"string" など）は見本ではない。
import type { FindListing, PaidRequestShape } from "@/lib/find/reads";
import { isTypePlaceholder } from "@/lib/observatory/declared-input-rules";

export const CALL_WITH_REASON_EXAMPLE_NOT_STORED =
  "example_not_stored. The catalog row keeps the HTTP method. A purchase row keeps a hash of the query and body vet402 sent.";

export const CALL_WITH_REASON_PURCHASE_VALUES_NOT_STORED =
  "purchase_request_values_not_stored. The purchase row records that vet402 paid this URL and does not keep the query or body.";

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

export type CallWith = {
  method: string | null;
  url: string;
  query: Record<string, string | number | boolean> | null;
  body: unknown;
  source: "purchase" | "catalog" | null;
  reason: string | null;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function httpMethod(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const method = v.trim().toUpperCase();
  return METHODS.has(method) ? method : null;
}

function queryExample(raw: unknown): Record<string, string | number | boolean> | null {
  if (raw === undefined || raw === null) return null;
  const rec = asRecord(raw);
  if (!rec) return null;
  const entries = Object.entries(rec);
  if (entries.length === 0) return null;
  if (entries.some(([, value]) => isTypePlaceholder(value))) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [name, value] of entries) {
    if (name.length === 0) return null;
    if (typeof value === "string") out[name] = value;
    else if (typeof value === "boolean") out[name] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[name] = value;
    else return null;
  }
  return out;
}

function containsPlaceholder(value: unknown): boolean {
  if (typeof value === "string") return isTypePlaceholder(value);
  if (Array.isArray(value)) return value.some(containsPlaceholder);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).some(containsPlaceholder);
  return false;
}

function bodyExample(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") return raw.trim() === "" || isTypePlaceholder(raw) ? null : raw;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (Array.isArray(raw)) {
    if (raw.length === 0 || containsPlaceholder(raw)) return null;
    return raw;
  }
  const rec = asRecord(raw);
  if (!rec) return null;
  if (Object.keys(rec).length === 0 || containsPlaceholder(rec)) return null;
  return rec;
}

function bazaarInputOf(raw: unknown): Record<string, unknown> | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const nested = asRecord(asRecord(asRecord(asRecord(rec.extensions)?.bazaar)?.info)?.input);
  if (nested) return nested;
  if ("queryParams" in rec || "body" in rec || "method" in rec) return rec;
  return null;
}

function fromPurchase(listing: FindListing, paid: PaidRequestShape): CallWith {
  const query = queryExample(paid.query);
  const body = bodyExample(paid.body);
  const hasExample = query !== null || body !== null;
  return {
    method: httpMethod(paid.method) ?? httpMethod(listing.method),
    url: listing.url,
    query,
    body,
    source: "purchase",
    reason: hasExample ? null : CALL_WITH_REASON_PURCHASE_VALUES_NOT_STORED,
  };
}

function fromCatalog(listing: FindListing, input: Record<string, unknown>): CallWith {
  const query = queryExample(input.queryParams);
  const body = bodyExample(input.body);
  const hasExample = query !== null || body !== null;
  return {
    method: httpMethod(input.method) ?? httpMethod(listing.method),
    url: listing.url,
    query,
    body,
    source: hasExample ? "catalog" : null,
    reason: hasExample ? null : CALL_WITH_REASON_EXAMPLE_NOT_STORED,
  };
}

/** 購入の形があればそれを優先する。無ければカタログの見本。どちらも無ければ null と理由。 */
export function callWithFor(listing: FindListing): CallWith {
  if (listing.paidRequest) return fromPurchase(listing, listing.paidRequest);
  const input = bazaarInputOf(listing.bazaarInput);
  if (input) return fromCatalog(listing, input);
  return {
    method: httpMethod(listing.method),
    url: listing.url,
    query: null,
    body: null,
    source: null,
    reason: CALL_WITH_REASON_EXAMPLE_NOT_STORED,
  };
}
