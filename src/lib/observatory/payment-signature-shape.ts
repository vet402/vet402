/**
 * x402 v2 PAYMENT-SIGNATURE shape: seller challenge extensions and paid-answer patterns
 * that mean vet402 sent the wrong payment envelope (not a seller refusal).
 */
import { createHash } from "node:crypto";
import net from "node:net";
import {
  challengeResourceFieldPresent,
  sellerResourceForPaymentShape,
  challengeDocumentOf,
} from "./arc-gateway";
import { isPublicUnicastIp } from "@/lib/net/public-address";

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

const PARSEABLE_ID_SUFFIX_CAP = 128;

/** Accept `^prefix[class]{m,n}$`, `+`, `*` quantifiers (seller patterns are never executed as RegExp). */
export function parseSafeSellerPaymentIdPattern(raw: string): SafeSellerPaymentIdPattern | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const m = raw.match(/^\^([^\[]*)\[([^\]]+)\](\{(\d+),(\d+)\}|\{(\d+)\}|\+|\*)\$$/);
  if (!m) return null;
  const prefix = m[1]!;
  const classInner = m[2]!;
  const quant = m[3]!;
  let minSuffix: number;
  let maxSuffix: number;
  if (quant === "+") {
    minSuffix = 1;
    maxSuffix = PARSEABLE_ID_SUFFIX_CAP;
  } else if (quant === "*") {
    minSuffix = 0;
    maxSuffix = PARSEABLE_ID_SUFFIX_CAP;
  } else if (m[4] !== undefined && m[5] !== undefined) {
    minSuffix = Number(m[4]);
    maxSuffix = Number(m[5]);
  } else {
    minSuffix = Number(m[6]);
    maxSuffix = minSuffix;
  }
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
    // RegExp class: leading or trailing `-` is a literal hyphen, not a range endpoint.
    if (inner[i] === "-" && (i === 0 || i === inner.length - 1)) {
      allowed.add("-");
      i += 1;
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
  if (candidate.startsWith(pattern.prefix)) {
    const suffix = candidate.slice(pattern.prefix.length);
    const trimmed = `${pattern.prefix}${suffix.slice(0, pattern.maxSuffix)}`;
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
  if (!c.pattern) return;
  buildPaymentIdentifierId("f".repeat(32), c.pattern, {
    minLength: c.minLength,
    maxLength: c.maxLength,
  });
}

export type L1PaymentIdentifierChain = "solana" | "xrpl" | "stellar" | "hedera";

/** One-time purchase materials typical on each non-EVM L1 chain (pre-sign length probes). */
export function l1PaymentIdentifierMaterialProbes(chain: L1PaymentIdentifierChain): readonly string[] {
  const hex64 = "a".repeat(64);
  const hex32 = "b".repeat(32);
  switch (chain) {
    case "solana":
      return [hex32, createHash("sha256").update(hex32).digest("hex")];
    case "xrpl":
    case "stellar":
      return [hex64];
    case "hedera":
      return ["0.0.12345@1704067200.123456789"];
  }
}

/** Before sign when material is not fixed yet: pattern reachability and any length bound one probe can meet. */
export function assertPaymentIdentifierPreSignReachable(
  challenge: { bodyText: string; headers: Headers },
  materialProbes: readonly string[],
): void {
  assertPaymentIdentifierPatternReachable(challenge);
  const c = challengeConstraints(challenge);
  if (c.minLength === undefined && c.maxLength === undefined) return;
  for (const probe of materialProbes) {
    try {
      buildPaymentIdentifierId(probe, c.pattern, {
        minLength: c.minLength,
        maxLength: c.maxLength,
      });
      return;
    } catch {
      continue;
    }
  }
  throw new Error(c.pattern ? "payment_identifier_id_pattern" : "payment_identifier_id_shape");
}

function paymentIdentifierMaterialFits(
  uniqueMaterial: string,
  challenge: { bodyText: string; headers: Headers },
): boolean {
  try {
    assertPaymentIdentifierBuildable(uniqueMaterial, challenge);
    return true;
  } catch {
    return false;
  }
}

/**
 * Raw one-time value for buildPaymentIdentifierId (memo, tx hash, transactionId, …).
 * Solana may fall back to sha256(memo) when the memo alone cannot satisfy length or pattern.
 */
export function resolvePaymentIdentifierUniqueMaterial(
  uniqueMaterial: string,
  challenge: { bodyText: string; headers: Headers },
  options?: { solanaMemoSha256Fallback?: boolean },
): string {
  if (paymentIdentifierMaterialFits(uniqueMaterial, challenge)) return uniqueMaterial;
  if (options?.solanaMemoSha256Fallback) {
    const hashed = createHash("sha256").update(uniqueMaterial).digest("hex");
    assertPaymentIdentifierBuildable(hashed, challenge);
    return hashed;
  }
  assertPaymentIdentifierBuildable(uniqueMaterial, challenge);
  return uniqueMaterial;
}

/** Attach extensions.payment-identifier to a v2 header when the 402 required it (single attach path for non-EVM). */
export function attachPaymentIdentifierWhenRequired(
  header: { headerName: string; headerValue: string },
  input: {
    required: boolean;
    uniqueMaterial: string;
    challenge: { bodyText: string; headers: Headers };
    solanaMemoSha256Fallback?: boolean;
  },
): { headerName: string; headerValue: string } {
  if (!input.required) return header;
  const material = resolvePaymentIdentifierUniqueMaterial(input.uniqueMaterial, input.challenge, {
    solanaMemoSha256Fallback: input.solanaMemoSha256Fallback,
  });
  return paymentHeaderWithChallengeIdentifier(header, material, input.challenge);
}

export type PaymentShapeFromHeader = {
  paymentIdentifierSent: boolean;
  paymentResourceEchoed: boolean;
  paymentAmountAligned: boolean | null;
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

function urlHasUserinfo(parsed: URL): boolean {
  return parsed.username.length > 0 || parsed.password.length > 0;
}

function isPathRootRelative(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

function hasEmbeddedControlChar(url: string): boolean {
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
}

/** Resolve a seller-declared resource.url (absolute or root-relative) against the candidate purchase URL. */
export function resolvePaymentResourceUrl(
  declaredText: string,
  candidateResourceUrl: string,
): string | null {
  try {
    if (/^https?:\/\//i.test(declaredText)) {
      const parsed = new URL(declaredText);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      if (urlHasUserinfo(parsed)) return null;
      return parsed.href;
    }
    if (!isPathRootRelative(declaredText)) return null;
    const base = new URL(candidateResourceUrl);
    const resolved = new URL(declaredText, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    if (resolved.origin !== base.origin) return null;
    if (urlHasUserinfo(resolved)) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

/**
 * A 402 resource.url is a declaration when it is absolute http(s) without userinfo, or a
 * root-relative path that resolves to the candidate URL origin. Returns the seller's original
 * text for PAYMENT-SIGNATURE (not the resolved absolute form).
 */
/** The live 402 challenge document includes a `resource` field (value may be unusable). */
export function paymentResourceDeclaredOnChallenge(input: { bodyText: string; headers: Headers }): boolean {
  return challengeResourceFieldPresent(input);
}

/** Shape flags for `paymentResourceDeclared` and `paymentResourceDeclaredUnusable` from the live 402. */
export function paymentResourceShapeFlags(input: {
  bodyText: string;
  headers: Headers;
  candidateResourceUrl?: string;
}): { paymentResourceDeclared: boolean; paymentResourceDeclaredUnusable: boolean } {
  if (!paymentResourceDeclaredOnChallenge(input)) {
    return { paymentResourceDeclared: false, paymentResourceDeclaredUnusable: false };
  }
  const shapeResource = sellerResourceForPaymentShape(input);
  const unusable = declaredPaymentResourceUrl(shapeResource, input.candidateResourceUrl) === null;
  return { paymentResourceDeclared: true, paymentResourceDeclaredUnusable: unusable };
}

/** Seller 402 carried a resource, but it cannot be used as a PAYMENT-SIGNATURE declaration. */
export function paymentResourceDeclaredUnusable(
  sellerResource: Record<string, unknown> | null,
  candidateResourceUrl?: string,
): boolean {
  if (sellerResource === null) return false;
  return declaredPaymentResourceUrl(sellerResource, candidateResourceUrl) === null;
}

export function declaredPaymentResourceUrl(
  sellerResource: Record<string, unknown> | null,
  candidateResourceUrl?: string,
): string | null {
  const url = resourceUrlOf(sellerResource);
  if (url === null || url.length === 0 || hasEdgeSpaceOrControl(url) || hasEmbeddedControlChar(url)) {
    return null;
  }
  if (url.startsWith("//")) return null;
  if (isPathRootRelative(url)) {
    if (typeof candidateResourceUrl !== "string" || candidateResourceUrl.length === 0) return null;
    return resolvePaymentResourceUrl(url, candidateResourceUrl) !== null ? url : null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    if (urlHasUserinfo(parsed)) return null;
    if (!isUsableHttpsDeclarationHost(parsed.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

function declarationHostnameForIpCheck(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) return h.slice(1, -1);
  return h;
}

function isUsableHttpsDeclarationHost(hostname: string): boolean {
  const bare = declarationHostnameForIpCheck(hostname);
  if (bare === "localhost" || bare.endsWith(".localhost")) return false;
  const ipKind = net.isIP(bare);
  if (ipKind === 4 || ipKind === 6) return isPublicUnicastIp(bare);
  return true;
}

function resolveSentResourceUrl(
  sentUrl: string | null,
  candidateResourceUrl: string | undefined,
): string | null {
  if (sentUrl === null) return null;
  if (typeof candidateResourceUrl === "string" && candidateResourceUrl.length > 0) {
    const resolved = resolvePaymentResourceUrl(sentUrl, candidateResourceUrl);
    if (resolved !== null) return resolved;
  }
  try {
    const parsed = new URL(sentUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (urlHasUserinfo(parsed)) return null;
    return parsed.href;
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
  const declaredUrl = declaredPaymentResourceUrl(input.sellerResource, input.resourceUrl);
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
 * not from the 402 challenge. Amount alignment is unknown when the header cannot be read.
 */
export function paymentShapeFromSentHeader(input: {
  header: { headerName: string; headerValue: string };
  sellerResource: Record<string, unknown> | null;
  resourceUrl?: string;
  /** 402 accept.amount before any authorization alignment (compare sent value to this). */
  challengeAcceptAmount?: string;
}): PaymentShapeFromHeader {
  const decoded = decodeSentPaymentHeader(input.header);
  if (!decoded) {
    return {
      paymentIdentifierSent: false,
      paymentResourceEchoed: false,
      paymentAmountAligned: null,
      paymentResourceUrlAligned: false,
    };
  }
  const paymentIdentifierSent = identifierIdOnHeader(decoded);
  const sentUrl = resourceUrlOf(decoded.resource);
  const declaredUrl = declaredPaymentResourceUrl(input.sellerResource, input.resourceUrl);
  const resolvedSent = resolveSentResourceUrl(sentUrl, input.resourceUrl);
  const resolvedDeclared =
    declaredUrl !== null ? resolveSentResourceUrl(declaredUrl, input.resourceUrl) : null;
  const paymentResourceEchoed =
    input.sellerResource !== null &&
    resolvedSent !== null &&
    resolvedDeclared !== null &&
    resolvedSent === resolvedDeclared;
  const paymentResourceUrlAligned =
    typeof input.resourceUrl === "string" && sentUrl !== null && sentUrl !== input.resourceUrl;
  const payload = asRecord(decoded.payload);
  const authorization = asRecord(payload?.authorization);
  const sentValue = authorization?.value;
  const declaredAmount = input.challengeAcceptAmount;
  let paymentAmountAligned: boolean | null;
  if (typeof sentValue !== "string") {
    paymentAmountAligned = null;
  } else if (typeof declaredAmount === "string") {
    paymentAmountAligned = sentValue === declaredAmount;
  } else {
    const accepted = asRecord(decoded.accepted);
    if (typeof accepted?.amount !== "string") {
      paymentAmountAligned = null;
    } else {
      paymentAmountAligned = sentValue === accepted.amount;
    }
  }
  return { paymentIdentifierSent, paymentResourceEchoed, paymentAmountAligned, paymentResourceUrlAligned };
}

/**
 * Copy payment-identifier onto a v2 PAYMENT-SIGNATURE header.
 * v1 X-PAYMENT has no extensions field, so the original header is returned.
 */
export function paymentHeaderWithChallengeIdentifier(
  header: { headerName: string; headerValue: string },
  uniqueMaterial: string,
  challenge: { bodyText: string; headers: Headers },
): { headerName: string; headerValue: string } {
  const decoded = decodeSentPaymentHeader(header);
  if (!decoded || decoded.x402Version !== 2) return header;
  const existing = asRecord(decoded.extensions) ?? {};
  const next = {
    ...decoded,
    extensions: {
      ...existing,
      ...paymentIdentifierFromChallenge(uniqueMaterial, challenge),
    },
  };
  return {
    headerName: header.headerName,
    headerValue: Buffer.from(JSON.stringify(next), "utf8").toString("base64"),
  };
}

/** Row meta.paymentShape for EVM x402 v1/v2 and Arc Gateway after the payment header bytes exist. */
export function paymentShapeMetaForEvmSignedHeader(input: {
  challengeForPaymentHeader: { bodyText: string; headers: Headers };
  header: { headerName: string; headerValue: string };
  candidateResourceUrl: string;
  paymentIdentifierRequired: boolean;
  challengeAcceptAmount?: string;
  /** Arc Gateway: sent identifier is not recorded (unknown attribution). */
  omitPaymentIdentifierSent?: boolean;
}): Record<string, unknown> {
  const sellerResource = sellerResourceForPaymentShape(input.challengeForPaymentHeader);
  const decoded = decodeSentPaymentHeader(input.header);
  const v1PaymentHeader = decoded?.x402Version === 1;
  const resourceFlags = v1PaymentHeader
    ? null
    : paymentResourceShapeFlags({
        bodyText: input.challengeForPaymentHeader.bodyText,
        headers: input.challengeForPaymentHeader.headers,
        candidateResourceUrl: input.candidateResourceUrl,
      });
  const observed = paymentShapeFromSentHeader({
    header: input.header,
    sellerResource,
    resourceUrl: input.candidateResourceUrl,
    challengeAcceptAmount: input.challengeAcceptAmount,
  });
  const {
    paymentIdentifierSent,
    paymentResourceEchoed,
    paymentResourceUrlAligned,
    ...restObserved
  } = observed;
  return {
    paymentIdentifierRequired: input.paymentIdentifierRequired,
    ...(resourceFlags
      ? {
          paymentResourceDeclared: resourceFlags.paymentResourceDeclared,
          paymentResourceDeclaredUnusable: resourceFlags.paymentResourceDeclaredUnusable,
          paymentResourceEchoed,
          paymentResourceUrlAligned,
        }
      : {}),
    ...restObserved,
    ...(input.omitPaymentIdentifierSent ? {} : { paymentIdentifierSent }),
  };
}
