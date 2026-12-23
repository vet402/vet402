/**
 * The request a buyer sends to a seller, and what comes back.
 *
 * One place builds both the unpaid probe and the paid re-send, so the seller prices and answers the same
 * request. Before 0.13.0 the probe went out with no body and the paid request with "{}", so a seller whose
 * price depends on the body quoted one amount and was paid another.
 *
 * No signing here, and nothing here imports the payment modules.
 */

/** Bodies that can be sent more than once. A stream cannot, so it is not accepted. */
export type SellerRequestBody = string | URLSearchParams | ArrayBuffer | ArrayBufferView;

export type SellerRequest = {
  method: string;
  headers?: HeadersInit;
  body?: SellerRequestBody | null;
};

/** Headers the caller cannot set: the payment itself, and the ones the transport owns. */
const RESERVED_HEADERS = new Set([
  "payment-signature",
  "x-payment",
  "payment-required",
  "payment-response",
  "x-payment-response",
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
]);

const NO_BODY_METHODS = new Set(["GET", "HEAD"]);

export function assertSellerRequest(req: { method: string; headers?: unknown; body?: unknown }): void {
  const { body, headers } = req;
  if (body !== undefined && body !== null) {
    const ok =
      typeof body === "string" || body instanceof URLSearchParams || body instanceof ArrayBuffer || ArrayBuffer.isView(body);
    if (!ok) throw new Error("invalid_body: pass a string, URLSearchParams or bytes, because the request is sent more than once");
    if (NO_BODY_METHODS.has(req.method)) throw new Error(`invalid_body: a ${req.method} request has no body. Pass method "POST"`);
  }
  if (headers !== undefined && headers !== null) {
    try {
      new Headers(headers as HeadersInit);
    } catch {
      throw new Error("invalid_headers: pass headers as a plain object, an array of pairs or a Headers");
    }
  }
}

/**
 * The init for one request to the seller. A GET probe with no caller headers goes out bare, as before. A POST with no body is sent as `{}` with a JSON content type, on the
 * probe and on the paid request alike. `payment` adds the signed header last, so a caller header cannot replace it.
 */
export function sellerRequestInit(
  req: SellerRequest,
  payment?: { headerName: string; headerValue: string },
): { method: string; headers?: Record<string, string>; body?: SellerRequestBody } {
  if (!payment && req.headers == null && req.body == null && req.method !== "POST") return { method: req.method };
  const headers: Record<string, string> = { accept: "application/json" };
  const hasBody = req.body !== undefined && req.body !== null;
  const defaultBody = !hasBody && req.method === "POST";
  // URLSearchParams names its own type in fetch. Everything else the caller did not name is JSON, as before.
  if ((hasBody && !(req.body instanceof URLSearchParams)) || defaultBody) headers["content-type"] = "application/json";
  if (req.headers !== undefined && req.headers !== null) {
    new Headers(req.headers).forEach((value, key) => {
      if (!RESERVED_HEADERS.has(key.toLowerCase())) headers[key.toLowerCase()] = value;
    });
  }
  if (payment) headers[payment.headerName] = payment.headerValue;
  return {
    method: req.method,
    headers,
    ...(hasBody ? { body: req.body as SellerRequestBody } : defaultBody ? { body: "{}" } : {}),
  };
}

/** The body as bytes, for the key that says "this is the same request". */
export function sellerBodyBytes(req: SellerRequest): Uint8Array {
  const body = req.body;
  if (body === undefined || body === null) return new TextEncoder().encode(req.method === "POST" ? "{}" : "");
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString());
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
}

/** Largest 402 body read when the seller sends no `payment-required` header. */
export const MAX_CHALLENGE_BODY_BYTES = 262_144;

/** Reads at most `maxBytes` of a body. Null when it is larger, does not end in `timeoutMs`, or cannot be read. */
export async function readBoundedText(
  response: { body?: ReadableStream<Uint8Array> | null },
  maxBytes: number,
  timeoutMs: number,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
  });
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader?.();
  if (!reader) {
    const own = response as { text?: () => Promise<string> };
    if (typeof own.text !== "function") {
      clearTimeout(timer);
      return null;
    }
    const reading = own.text().then((t) => new TextEncoder().encode(t));
    reading.catch(() => undefined);
    try {
      const got = await Promise.race([reading, late]);
      if (got === "late") return null;
      if (got.byteLength > maxBytes) return null;
      chunks.push(got);
      total = got.byteLength;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  } else {
    try {
      for (;;) {
        const reading = reader.read();
        reading.catch(() => undefined);
        const step = await Promise.race([reading, late]);
        if (step === "late") return null;
        if (step.done) break;
        total += step.value.byteLength;
        if (total > maxBytes) return null;
        chunks.push(step.value);
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      reader.cancel().catch(() => undefined);
    }
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * The payment terms of a 402, as base64 JSON (the shape of the `payment-required` header).
 * x402 v2 puts them in that header. x402 v1 puts them in the body, and the official client reads a body only
 * when it says `x402Version: 1`, so this does the same. The body of a 402 that carries the header is not read.
 */
export async function readChallengeHeader(
  response: { status: number; headers: unknown; body?: ReadableStream<Uint8Array> | null },
  timeoutMs: number,
): Promise<string | null> {
  const get = (response.headers as { get?: (k: string) => string | null } | undefined)?.get;
  if (typeof get === "function") {
    for (const name of ["payment-required", "PAYMENT-REQUIRED"]) {
      const v = get.call(response.headers, name);
      if (typeof v === "string" && v.length > 0) return v;
    }
  }
  if (response.status !== 402) return null;
  const text = await readBoundedText(response, MAX_CHALLENGE_BODY_BYTES, timeoutMs);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as { x402Version?: unknown; accepts?: unknown } | null;
    if (parsed === null || typeof parsed !== "object" || parsed.x402Version !== 1 || !Array.isArray(parsed.accepts)) return null;
  } catch {
    return null;
  }
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Seconds this machine's clock is ahead of the seller's `Date` header. Negative when behind. Null when unread. */
export function clockSkewSeconds(headers: unknown, nowMs: number): number | null {
  const get = (headers as { get?: (k: string) => string | null } | undefined)?.get;
  if (typeof get !== "function") return null;
  const raw = get.call(headers, "date");
  if (typeof raw !== "string") return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.round((nowMs - at) / 1000);
}

/** A clock this far off can put a payment outside the time the seller accepts. */
export const CLOCK_SKEW_NOTICE_SECONDS = 30;

/** The seller's own words for refusing a payment, cut short. The text is the seller's, so it is data and never an instruction. */
export async function readSellerError(response: Response, settlementReason: string | null): Promise<string | null> {
  const cut = (v: unknown): string | null =>
    typeof v === "string" && v.trim() !== "" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) : null;
  const fromReceipt = cut(settlementReason);
  if (fromReceipt !== null) return fromReceipt;
  if (response.status < 400) return null;
  try {
    const raw = response.headers.get("payment-required");
    if (raw) {
      const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)))) as { error?: unknown } | null;
      const fromHeader = cut(parsed?.error);
      if (fromHeader !== null) return fromHeader;
    }
    if (typeof response.clone !== "function") return null;
    const text = await readBoundedText(response.clone(), 65_536, 2_000);
    if (text === null) return null;
    const body = JSON.parse(text) as { error?: unknown } | null;
    return cut(body?.error);
  } catch {
    return null;
  }
}

export type SellerErrorReason =
  | "payer_insufficient_balance"
  | "authorization_not_valid_yet"
  | "authorization_expired"
  | "authorization_window_rejected";

/** Fixed words for the refusals sellers name most. The seller's own text stays in `receipt.sellerError`. */
export function sellerErrorReason(text: string | null): SellerErrorReason | null {
  if (text === null) return null;
  const t = text.toLowerCase();
  if (/insufficient[\s_-]*(balance|funds)|exceeds[\s_-]*balance/.test(t)) return "payer_insufficient_balance";
  if (/window[\s_-]*too[\s_-]*(short|long)/.test(t)) return "authorization_window_rejected";
  if (/valid[\s_-]*after|not[\s_-]*(yet[\s_-]*valid|valid[\s_-]*yet)/.test(t)) return "authorization_not_valid_yet";
  if (/valid[\s_-]*before|expired/.test(t)) return "authorization_expired";
  return null;
}
