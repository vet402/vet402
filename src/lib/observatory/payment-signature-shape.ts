/**
 * x402 v2 PAYMENT-SIGNATURE shape: seller challenge extensions and paid-answer patterns
 * that mean vet402 sent the wrong payment envelope (not a seller refusal).
 */
import { challengeDocumentOf } from "./arc-gateway";

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Parsed seller `id.pattern`: literal prefix + bounded suffix over [a-zA-Z0-9_-] only. */
export type SafeSellerPaymentIdPattern = {
  prefix: string;
  minSuffix: number;
  maxSuffix: number;
  charAllowed: (c: string) => boolean;
};

export type PaymentIdentifierIdConstraints = {
  pattern: SafeSellerPaymentIdPattern | null;
  minLength?: number;
  maxLength?: number;
};

function isSafeIdChar(c: string): boolean {
  return c.length === 1 && /^[a-zA-Z0-9_-]$/.test(c);
}

/** Accept only `^<literal prefix>[<alnum/_ -> class>]{m,n}$` (seller patterns are never executed as RegExp). */
export function parseSafeSellerPaymentIdPattern(raw: string): SafeSellerPaymentIdPattern | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const single = raw.match(/^\^([^[\]\\^$.*+?{}()|]+)\[([^\]]+)\]\{(\d+)\}\$$/);
  const ranged = raw.match(/^\^([^[\]\\^$.*+?{}()|]+)\[([^\]]+)\]\{(\d+),(\d+)\}\$$/);
  const m = ranged ?? single;
  if (!m) return null;
  const prefix = m[1]!;
  const classInner = m[2]!;
  const minSuffix = Number(m[3]);
  const maxSuffix = ranged ? Number(m[4]) : minSuffix;
  if (!Number.isInteger(minSuffix) || !Number.isInteger(maxSuffix) || minSuffix < 0 || maxSuffix < minSuffix) {
    return null;
  }
  const charAllowed = charClassPredicate(classInner);
  if (!charAllowed) return null;
  return { prefix, minSuffix, maxSuffix, charAllowed };
}

function charClassPredicate(inner: string): ((c: string) => boolean) | null {
  const allowed = new Set<string>();
  for (let i = 0; i < inner.length; ) {
    if (inner[i] === "\\" && i + 1 < inner.length) {
      const esc = inner[i + 1]!;
      if (!isSafeIdChar(esc) && esc !== "-" && esc !== "]") return null;
      allowed.add(esc);
      i += 2;
      continue;
    }
    if (i + 2 < inner.length && inner[i + 1] === "-") {
      const a = inner[i]!;
      const b = inner[i + 2]!;
      if (!isSafeIdChar(a) || !isSafeIdChar(b)) return null;
      const ac = a.charCodeAt(0);
      const bc = b.charCodeAt(0);
      if (ac > bc) return null;
      for (let c = ac; c <= bc; c++) {
        const ch = String.fromCharCode(c);
        if (!isSafeIdChar(ch)) return null;
        allowed.add(ch);
      }
      i += 3;
      continue;
    }
    const ch = inner[i]!;
    if (!isSafeIdChar(ch)) return null;
    allowed.add(ch);
    i += 1;
  }
  if (allowed.size === 0) return null;
  return (c: string) => allowed.has(c);
}

export function idMatchesSafeSellerPaymentIdPattern(
  id: string,
  spec: SafeSellerPaymentIdPattern,
  lengthBounds?: { minLength?: number; maxLength?: number },
): boolean {
  if (lengthBounds?.minLength !== undefined && id.length < lengthBounds.minLength) return false;
  if (lengthBounds?.maxLength !== undefined && id.length > lengthBounds.maxLength) return false;
  if (!id.startsWith(spec.prefix)) return false;
  const suffix = id.slice(spec.prefix.length);
  if (suffix.length < spec.minSuffix || suffix.length > spec.maxSuffix) return false;
  for (const ch of suffix) {
    if (!spec.charAllowed(ch)) return false;
  }
  return true;
}

function idSchemaOnChallenge(input: { bodyText: string; headers: Headers }): Record<string, unknown> | null {
  const doc = challengeDocumentOf(input);
  const ext = asRecord(asRecord(doc)?.extensions)?.["payment-identifier"] as Record<string, unknown> | undefined;
  const schema = asRecord(ext?.schema);
  return asRecord(asRecord(schema?.properties)?.id);
}

/** The live 402 declares a unique payment-identifier on the PAYMENT-SIGNATURE extension. */
export function paymentIdentifierRequiredOnChallenge(input: { bodyText: string; headers: Headers }): boolean {
  const doc = challengeDocumentOf(input);
  const ext = asRecord(asRecord(doc)?.extensions)?.["payment-identifier"];
  if (!ext || typeof ext !== "object") return false;
  const info = asRecord((ext as Record<string, unknown>).info);
  return info?.required === true;
}

/** Seller JSON Schema on extensions.payment-identifier.id (pattern parsed safely; never compiled). */
export function paymentIdentifierIdConstraintsOnChallenge(input: {
  bodyText: string;
  headers: Headers;
}): PaymentIdentifierIdConstraints {
  const idSchema = idSchemaOnChallenge(input);
  const patternRaw = idSchema?.pattern;
  let pattern: SafeSellerPaymentIdPattern | null = null;
  if (typeof patternRaw === "string" && patternRaw.length > 0) {
    pattern = parseSafeSellerPaymentIdPattern(patternRaw);
  }
  const minLength = typeof idSchema?.minLength === "number" ? idSchema.minLength : undefined;
  const maxLength = typeof idSchema?.maxLength === "number" ? idSchema.maxLength : undefined;
  return { pattern, minLength, maxLength };
}

/** @deprecated Prefer paymentIdentifierIdConstraintsOnChallenge; returns parsed safe pattern only. */
export function paymentIdentifierIdPatternOnChallenge(input: {
  bodyText: string;
  headers: Headers;
}): SafeSellerPaymentIdPattern | null {
  return paymentIdentifierIdConstraintsOnChallenge(input).pattern;
}

const DEFAULT_PAYMENT_ID_MIN = 16;
const DEFAULT_PAYMENT_ID_MAX = 128;

function normalizeUniqueMaterial(uniqueMaterial: string): string {
  const stripped = uniqueMaterial.startsWith("0x") ? uniqueMaterial.slice(2) : uniqueMaterial;
  return stripped.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function defaultIdShapeOk(id: string, lengthBounds?: { minLength?: number; maxLength?: number }): boolean {
  const min = lengthBounds?.minLength ?? DEFAULT_PAYMENT_ID_MIN;
  const max = lengthBounds?.maxLength ?? DEFAULT_PAYMENT_ID_MAX;
  if (id.length < min || id.length > max) return false;
  for (const ch of id) {
    if (!isSafeIdChar(ch)) return false;
  }
  return true;
}

function candidatesForMaterial(core: string, sellerPattern: SafeSellerPaymentIdPattern | null): string[] {
  const prefixed = `pay_${core}`;
  if (sellerPattern) {
    if (sellerPattern.prefix.includes("pay_")) return [prefixed, core];
    return [core, prefixed];
  }
  return [prefixed, core];
}

function fitToPattern(
  candidate: string,
  pattern: SafeSellerPaymentIdPattern,
  lengthBounds?: { minLength?: number; maxLength?: number },
): string | null {
  if (idMatchesSafeSellerPaymentIdPattern(candidate, pattern, lengthBounds)) return candidate;
  if (pattern.prefix.includes("pay_") && candidate.startsWith("pay_")) {
    const suffix = candidate.slice(4);
    const trimmed = `pay_${suffix.slice(0, pattern.maxSuffix)}`;
    if (idMatchesSafeSellerPaymentIdPattern(trimmed, pattern, lengthBounds)) return trimmed;
  }
  return null;
}

/**
 * Build a payment-identifier id from one-time material (EVM nonce, Solana memo, …).
 * Defaults to `pay_<material>`. Throws payment_identifier_id_pattern when the seller pattern cannot be met.
 */
export function buildPaymentIdentifierId(
  uniqueMaterial: string,
  sellerPattern?: SafeSellerPaymentIdPattern | null,
  lengthBounds?: { minLength?: number; maxLength?: number },
): string {
  const core = normalizeUniqueMaterial(uniqueMaterial);
  if (core.length === 0) throw new Error("payment_identifier_id_pattern");
  const pattern = sellerPattern ?? null;
  for (const raw of candidatesForMaterial(core, pattern)) {
    if (pattern) {
      const fitted = fitToPattern(raw, pattern, lengthBounds);
      if (fitted) return fitted;
    } else if (defaultIdShapeOk(raw, lengthBounds)) {
      return raw;
    }
  }
  throw new Error(pattern ? "payment_identifier_id_pattern" : "payment_identifier_id_shape");
}

function challengeConstraints(challenge: { bodyText: string; headers: Headers }): PaymentIdentifierIdConstraints {
  return paymentIdentifierIdConstraintsOnChallenge(challenge);
}

/** Validate buildability before signing; returns the id that would be sent. */
export function assertPaymentIdentifierBuildable(
  uniqueMaterial: string,
  challenge: { bodyText: string; headers: Headers },
): string {
  const c = challengeConstraints(challenge);
  const rawPattern = idSchemaOnChallenge(challenge)?.pattern;
  if (typeof rawPattern === "string" && rawPattern.length > 0 && c.pattern === null) {
    throw new Error("payment_identifier_id_pattern");
  }
  return buildPaymentIdentifierId(uniqueMaterial, c.pattern, {
    minLength: c.minLength,
    maxLength: c.maxLength,
  });
}

export function paymentIdentifierFromChallenge(
  uniqueMaterial: string,
  challenge: { bodyText: string; headers: Headers },
): Record<string, unknown> {
  const c = challengeConstraints(challenge);
  const rawPattern = idSchemaOnChallenge(challenge)?.pattern;
  if (typeof rawPattern === "string" && rawPattern.length > 0 && c.pattern === null) {
    throw new Error("payment_identifier_id_pattern");
  }
  const id = buildPaymentIdentifierId(uniqueMaterial, c.pattern, {
    minLength: c.minLength,
    maxLength: c.maxLength,
  });
  return paymentIdentifierExtensions(id, c.pattern, {
    minLength: c.minLength,
    maxLength: c.maxLength,
  });
}

/** Build extensions.payment-identifier for PAYMENT-SIGNATURE. Throws when id is not extension-safe. */
export function paymentIdentifierExtensions(
  id: string,
  sellerPattern?: SafeSellerPaymentIdPattern | null,
  lengthBounds?: { minLength?: number; maxLength?: number },
): Record<string, unknown> {
  if (sellerPattern) {
    if (!idMatchesSafeSellerPaymentIdPattern(id, sellerPattern, lengthBounds)) {
      throw new Error("payment_identifier_id_pattern");
    }
    return { "payment-identifier": { info: { id } } };
  }
  if (!defaultIdShapeOk(id, lengthBounds)) {
    throw new Error("payment_identifier_id_shape");
  }
  return { "payment-identifier": { info: { id } } };
}

/** Probe whether any realistic one-time material can satisfy the seller pattern (before gateway sign). */
export function assertPaymentIdentifierPatternReachable(challenge: { bodyText: string; headers: Headers }): void {
  const c = challengeConstraints(challenge);
  const rawPattern = idSchemaOnChallenge(challenge)?.pattern;
  if (typeof rawPattern === "string" && rawPattern.length > 0 && c.pattern === null) {
    throw new Error("payment_identifier_id_pattern");
  }
  if (!c.pattern) return;
  buildPaymentIdentifierId("f".repeat(32), c.pattern, {
    minLength: c.minLength,
    maxLength: c.maxLength,
  });
}

export type PaymentShapeFromHeader = {
  paymentIdentifierSent: boolean;
  paymentResourceEchoed: boolean;
  paymentAmountAligned: boolean;
  paymentResourceUrlAligned: boolean;
};

function resourceUrlOf(value: unknown): string | null {
  const rec = asRecord(value);
  return rec && typeof rec.url === "string" ? rec.url : null;
}

function hasEdgeSpaceOrControl(url: string): boolean {
  if (url.length === 0) return false;
  const first = url.charCodeAt(0);
  const last = url.charCodeAt(url.length - 1);
  const edge = (c: number) => c <= 0x1f || c === 0x7f || c === 0x20;
  return edge(first) || edge(last);
}

/**
 * A 402 resource.url is a declaration only when it is an absolute http(s) URL
 * with no leading or trailing space or control character (U+0000–U+001F, U+007F).
 */
export function declaredPaymentResourceUrl(
  sellerResource: Record<string, unknown> | null,
): string | null {
  const url = resourceUrlOf(sellerResource);
  if (url === null || url.length === 0 || hasEdgeSpaceOrControl(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * v2 EVM PAYMENT-SIGNATURE resource. Keep the traditional `{ url: resourceUrl }`
 * unless the 402 resource.url differs from the url vet402 would send. Then send
 * only `{ url: declaredUrl }`. Extra 402 fields stay off the header.
 */
export function evmV2PaymentSignatureResource(input: {
  resourceUrl: string;
  sellerResource: Record<string, unknown> | null;
}): { url: string } | undefined {
  const declaredUrl = declaredPaymentResourceUrl(input.sellerResource);
  if (declaredUrl !== null && declaredUrl !== input.resourceUrl) return { url: declaredUrl };
  return undefined;
}

function decodeSentPaymentHeader(header: { headerName: string; headerValue: string }): Record<string, unknown> | null {
  const value = header.headerValue;
  const mpp = /^Payment\s+(\S+)$/.exec(value);
  try {
    const json = Buffer.from(mpp ? mpp[1]! : value, mpp ? "base64url" : "base64").toString("utf8");
    return asRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

function identifierIdOnHeader(decoded: Record<string, unknown>): boolean {
  const ext = asRecord(decoded.extensions);
  const ident = asRecord(ext?.["payment-identifier"]);
  const info = asRecord(ident?.info);
  return typeof info?.id === "string" && info.id.length > 0;
}

/**
 * Flags for public attribution come from the header bytes that were built,
 * not from the 402 challenge. An undecodable header leaves every flag false.
 */
export function paymentShapeFromSentHeader(input: {
  header: { headerName: string; headerValue: string };
  sellerResource: Record<string, unknown> | null;
  resourceUrl?: string;
}): PaymentShapeFromHeader {
  const decoded = decodeSentPaymentHeader(input.header);
  if (!decoded) {
    return {
      paymentIdentifierSent: false,
      paymentResourceEchoed: false,
      paymentAmountAligned: false,
      paymentResourceUrlAligned: false,
    };
  }
  const paymentIdentifierSent = identifierIdOnHeader(decoded);
  const sentUrl = resourceUrlOf(decoded.resource);
  const declaredUrl = declaredPaymentResourceUrl(input.sellerResource);
  const paymentResourceEchoed =
    input.sellerResource !== null && sentUrl !== null && declaredUrl !== null && sentUrl === declaredUrl;
  const paymentResourceUrlAligned =
    typeof input.resourceUrl === "string" && sentUrl !== null && sentUrl !== input.resourceUrl;
  const payload = asRecord(decoded.payload);
  const authorization = asRecord(payload?.authorization);
  const accepted = asRecord(decoded.accepted);
  const paymentAmountAligned =
    typeof authorization?.value === "string" &&
    typeof accepted?.amount === "string" &&
    authorization.value === accepted.amount;
  return { paymentIdentifierSent, paymentResourceEchoed, paymentAmountAligned, paymentResourceUrlAligned };
}
