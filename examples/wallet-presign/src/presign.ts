export type FetchFn = typeof fetch;

export const DEFAULT_ORIGIN = "https://vet402.com";

export type PresignAcceptResult = {
  index: number;
  readable: boolean;
  scheme: string | null;
  network: string | null;
  asset: string | null;
  amount: string | null;
  pay_to: string | null;
  terms_match: boolean | null;
  reason_codes: string[];
};

export type PresignResponse = {
  resource_url: string;
  resource_url_source?: string | null;
  canonical_url?: string | null;
  method?: string | null;
  not_in_catalog?: boolean;
  recommendation: string | null;
  reason_codes: string[];
  truncated?: boolean;
  next_action?: unknown;
  spending_halted?: boolean;
  verified_terms?: unknown;
  verified_pay_to_by_network?: unknown;
  x402_version?: number | null;
  accepts: PresignAcceptResult[];
  matching_accepts: number[];
  terms_note?: string;
  record_url?: string | null;
  diagnose_url?: string | null;
  check_url?: string;
  rules_version?: string;
  as_of?: string;
  alternatives?: unknown;
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const strOrNull = (x: unknown): boolean => x === null || typeof x === "string";

function isAcceptRow(v: unknown): v is PresignAcceptResult {
  if (!isObj(v)) return false;
  return (
    Number.isInteger(v.index) &&
    typeof v.readable === "boolean" &&
    (v.terms_match === null || typeof v.terms_match === "boolean") &&
    Array.isArray(v.reason_codes) &&
    v.reason_codes.every((c) => typeof c === "string") &&
    strOrNull(v.scheme) &&
    strOrNull(v.network) &&
    strOrNull(v.asset) &&
    strOrNull(v.amount) &&
    strOrNull(v.pay_to)
  );
}

export function parsePresignResponse(body: unknown): PresignResponse | null {
  if (!isObj(body)) return null;
  if (typeof body.resource_url !== "string") return null;
  if (!("recommendation" in body)) return null;
  const rec = body.recommendation;
  if (rec !== null && typeof rec !== "string") return null;
  if (!Array.isArray(body.reason_codes) || !body.reason_codes.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(body.accepts) || !body.accepts.every(isAcceptRow)) return null;
  if (!Array.isArray(body.matching_accepts) || !body.matching_accepts.every((n) => Number.isInteger(n))) return null;
  return body as unknown as PresignResponse;
}

export type PresignOptions = {
  fetch?: FetchFn;
  origin?: string;
};

/**
 * Returns the raw JSON so that warningFor() decides how to show an unreadable answer (caution).
 * Key-less POST /api/v1/check/presign with the 402 body or { challenge, url?, method? } wrapper.
 */
export async function presign(body402: unknown, options: PresignOptions = {}): Promise<unknown> {
  const fetchFn = options.fetch ?? fetch;
  const origin = (options.origin ?? DEFAULT_ORIGIN).replace(/\/$/, "");
  const url = `${origin}/api/v1/check/presign`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body402),
  });
  const raw: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = isObj(raw) && typeof raw.error === "string" ? raw.error : `HTTP ${res.status}`;
    throw new Error(`presign ${detail}`);
  }
  return raw;
}