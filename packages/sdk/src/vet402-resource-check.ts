/**
 * Read-only resource judgment (resolve + payer decision) for the zero-code guard.
 * Uses an unpatchable fetch; never signs or pays.
 */
import { clientIdentityHeaders } from "./user-agent.js";
import { hostFromUrl, primaryReasonCode, recordVet402SpanAttributes, type Vet402SpanRecord } from "./vet402-otel.js";
import { isLocalHost } from "./local-host.js";
import { vet402LimitReasonCode } from "./vet402-limit.js";

const DEFAULT_API = "https://vet402.com/api/v1";
const RESOURCE_ID_RE = /^[0-9a-f]{64}$/;

export type Vet402ResourceCheckOptions = {
  fetch?: typeof fetch;
  apiBase?: string;
  /** Sent as Authorization: Bearer on resolve and decision only (same trimming as safePay / beforePay). */
  apiKey?: string;
  method?: string;
  /**
   * The network the payment is made on, as CAIP-2 or a name such as "base" or "solana". Without it vet402 reads the
   * Base listing first, which can differ from the listing on another network. Pass it when you know it.
   */
  network?: string;
  recordSpan?: boolean;
  /** Stops the two vet402 reads (resolve, decision) when it fires. */
  signal?: AbortSignal | null;
};

export type Vet402ResourceCheckResult = Vet402SpanRecord & {
  recommendation: string | null;
  degraded: boolean;
  blockedByPolicy: boolean;
  /** The network this answer was asked for. Null when `network` was not passed. */
  network: string | null;
};

function apiRoot(base?: string): string {
  const raw = base ?? (typeof process !== "undefined" ? process.env?.VET402_API_URL : undefined) ?? DEFAULT_API;
  const trimmed = raw.replace(/\/$/, "");
  return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed.replace(/\/api\/v1$/, "")}/api/v1`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function vet402BearerApiKey(options: Vet402ResourceCheckOptions): string | undefined {
  const raw = options.apiKey;
  if (raw === undefined || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed !== "" ? trimmed : undefined;
}

async function unavailableRecord(
  started: number,
  host: string,
  reasonCode: string,
  options: Vet402ResourceCheckOptions,
): Promise<Vet402ResourceCheckResult> {
  const record: Vet402ResourceCheckResult = {
    verdict: "unavailable",
    host,
    reasonCode,
    latencyMs: Math.round(performance.now() - started),
    recommendation: null,
    degraded: false,
    blockedByPolicy: true,
    network: networkOf(options),
  };
  if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
  return record;
}

function networkOf(options: Vet402ResourceCheckOptions): string | null {
  const name = typeof options.network === "string" ? options.network.trim() : "";
  return name === "" ? null : name;
}

function resourceIdOf(resolved: unknown): string | null {
  if (!isPlainObject(resolved)) return null;
  const resource = resolved.resource;
  if (!isPlainObject(resource)) return null;
  const id = resource.resource_id;
  return typeof id === "string" && RESOURCE_ID_RE.test(id) ? id : null;
}

function vet402ApiHost(apiRootUrl: string): string {
  try {
    return new URL(apiRootUrl).hostname;
  } catch {
    return "vet402.com";
  }
}

// Query names that carry credentials or signatures. The guard drops them before the URL
// leaves the process. The first 11 are the server's `VOLATILE_QUERY_KEYS`
// (src/lib/ids/canonical.ts), which it already ignores when it builds a resource id, so dropping
// them never changes the match. The rest are dropped for privacy only. A listing whose URL needs
// one of them resolves as unlisted, which the guard records and never blocks.
const SECRET_QUERY_KEYS: ReadonlySet<string> = new Set([
  "sig",
  "signature",
  "ts",
  "timestamp",
  "nonce",
  "token",
  "apikey",
  "api_key",
  "key",
  "expires",
  "exp",
  "access_token",
  "client_secret",
  "secret",
  "password",
  "auth",
  "authorization",
  "awsaccesskeyid",
  "googleaccessid",
]);

// Signed storage URLs (S3, GCS) put their credentials in X-Amz-* and X-Goog-* names. A redirect
// often lands on one, and the guard checks the landing URL, so these are dropped as a family.
const SECRET_QUERY_PREFIXES: readonly string[] = ["x-amz-", "x-goog-"];

function isSecretQueryKey(name: string): boolean {
  const k = name.toLowerCase();
  return SECRET_QUERY_KEYS.has(k) || SECRET_QUERY_PREFIXES.some((p) => k.startsWith(p));
}

/**
 * The URL as it is sent to vet402: no user:password, no fragment, no credential-like query names.
 * An http:// URL is looked up as its https:// twin. vet402 lists https URLs only, so the http form
 * can never be a listing itself, and a seller that redirects http to https would otherwise let a
 * BLOCK listing through (F17). Looking up the https twin is the same as "either form is BLOCK".
 * Exported for tests.
 */
export function urlForVet402Lookup(resourceUrl: string): string {
  try {
    const u = new URL(resourceUrl);
    if (u.protocol === "http:") u.protocol = "https:";
    u.username = "";
    u.password = "";
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (isSecretQueryKey(k)) u.searchParams.delete(k);
    }
    return u.href;
  } catch {
    return "";
  }
}

export { isLocalHost };

/** True when beforePay does not ask vet402 (local, non-HTTP, or vet402's own API). */
export function vet402SkipsResourceLookup(resourceUrl: string, apiBase?: string): boolean {
  return shouldSkipUrl(resourceUrl, apiRoot(apiBase));
}

function shouldSkipUrl(resourceUrl: string, apiRootUrl: string): boolean {
  try {
    const u = new URL(resourceUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return true;
    if (isLocalHost(u.hostname)) return true;
    const apiHost = vet402ApiHost(apiRootUrl);
    return u.hostname === apiHost || u.hostname.endsWith(`.${apiHost}`);
  } catch {
    return true;
  }
}

export function vet402GuardWouldBlock(
  result: Pick<Vet402ResourceCheckResult, "recommendation" | "degraded" | "blockedByPolicy"> & { verdict?: string },
): boolean {
  // Not checked on purpose (vet402's own API, loopback / private hosts, non-HTTP schemes) or not
  // listed on vet402: never blocked.
  if (result.verdict === "skip" || result.verdict === "unlisted") return false;
  if (result.blockedByPolicy) return true;
  if (result.degraded) return true;
  if (result.recommendation === null) return true;
  return result.recommendation !== "ALLOW";
}

/**
 * Resolve a resource URL and read the payer decision; returns span-oriented fields.
 */
export async function checkVet402Resource(
  resourceUrl: string,
  options: Vet402ResourceCheckOptions = {},
): Promise<Vet402ResourceCheckResult> {
  const started = performance.now();
  const host = hostFromUrl(resourceUrl);
  const root = apiRoot(options.apiBase);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const method = options.method ?? "GET";
  const network = networkOf(options);
  const networkQuery = network === null ? "" : `&network=${encodeURIComponent(network)}`;

  if (shouldSkipUrl(resourceUrl, root)) {
    const record: Vet402ResourceCheckResult = {
      verdict: "skip",
      host,
      reasonCode: "skip",
      latencyMs: Math.round(performance.now() - started),
      recommendation: null,
      degraded: false,
      blockedByPolicy: false,
      network,
    };
    if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
    return record;
  }

  // vet402 lists https URLs of at most 2048 characters only (src/lib/resolve/classify.ts). An http
  // URL is looked up as its https twin (see urlForVet402Lookup). Anything still not https or over
  // the limit is unlisted by definition: recorded, never sent, never blocked.
  const lookupUrl = urlForVet402Lookup(resourceUrl);
  if (!lookupUrl.startsWith("https://") || lookupUrl.length > 2048) {
    const record: Vet402ResourceCheckResult = {
      verdict: "unlisted",
      host,
      reasonCode: "resource_unlisted",
      latencyMs: Math.round(performance.now() - started),
      recommendation: null,
      degraded: false,
      blockedByPolicy: false,
      network,
    };
    if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
    return record;
  }

  const apiKey = vet402BearerApiKey(options);
  const headers: Record<string, string> = {
    accept: "application/json",
    ...clientIdentityHeaders(),
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };

  let recommendation: string | null = null;
  let degraded = false;
  let reasonCodes: string[] = [];
  let formulaVersion: string | undefined;

  try {
    const resolveUrl = `${root}/resolve?q=${encodeURIComponent(lookupUrl)}&method=${encodeURIComponent(method)}${networkQuery}`;
    const resolveRes = await fetchImpl(resolveUrl, { headers, signal: options.signal ?? undefined });
    const resolved = await readJson(resolveRes);
    const resolveLimit = vet402LimitReasonCode(resolveRes.status, resolved);
    if (resolveLimit !== null) {
      return unavailableRecord(started, host, resolveLimit, options);
    }
    // The network name was not understood, so this says nothing about the URL.
    if (resolveRes.status === 400 && isPlainObject(resolved) && resolved.error === "invalid_network") {
      return unavailableRecord(started, host, "invalid_network", options);
    }
    const resourceId = resolveRes.ok ? resourceIdOf(resolved) : null;

    if (!resourceId) {
      // resolve answered but vet402 has no listing for this URL (an LLM API, a trace exporter, any
      // non-x402 call): recorded, never blocked. A resolve that did not answer (429, 5xx, bad body)
      // is unreadable, and block mode refuses it.
      // 400 is the server saying the URL can never be a listing (not https, over 2048 characters).
      const unlisted = (resolveRes.ok && isPlainObject(resolved)) || resolveRes.status === 400;
      const latencyMs = Math.round(performance.now() - started);
      const record: Vet402ResourceCheckResult = {
        verdict: unlisted ? "unlisted" : "unavailable",
        host,
        reasonCode: unlisted ? "resource_unlisted" : "evidence_unavailable",
        latencyMs,
        recommendation: null,
        degraded: false,
        blockedByPolicy: !unlisted,
        network,
      };
      if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
      return record;
    }

    const decisionUrl = `${root}/resources/${resourceId}/decision?role=payer&url=${encodeURIComponent(lookupUrl)}${networkQuery}`;
    const decisionRes = await fetchImpl(decisionUrl, { headers, signal: options.signal ?? undefined });
    const body = await readJson(decisionRes);
    const decisionLimit = vet402LimitReasonCode(decisionRes.status, body);
    if (decisionLimit !== null) {
      return unavailableRecord(started, host, decisionLimit, options);
    }

    if (!decisionRes.ok || !isPlainObject(body)) {
      return unavailableRecord(started, host, "evidence_unavailable", options);
    }

    const rec = body.recommendation;
    recommendation = typeof rec === "string" ? rec : null;
    degraded = body.degraded === true;
    reasonCodes = Array.isArray(body.reason_codes)
      ? body.reason_codes.filter((r): r is string => typeof r === "string")
      : [];
    if (recommendation === null && body.network_unmatched === true) reasonCodes = ["network_unmatched"];
    if (typeof body.rules_version === "string") formulaVersion = body.rules_version;
  } catch {
    const latencyMs = Math.round(performance.now() - started);
    const record: Vet402ResourceCheckResult = {
      verdict: "unavailable",
      host,
      reasonCode: "evidence_unavailable",
      latencyMs,
      recommendation: null,
      degraded: false,
      blockedByPolicy: true,
      network,
    };
    if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
    return record;
  }

  const latencyMs = Math.round(performance.now() - started);
  const verdict = recommendation ?? "unavailable";
  const blockedByPolicy = vet402GuardWouldBlock({ recommendation, degraded, blockedByPolicy: false });
  const record: Vet402ResourceCheckResult = {
    verdict,
    host,
    reasonCode: primaryReasonCode(reasonCodes, degraded ? "degraded" : verdict),
    formulaVersion,
    latencyMs,
    recommendation,
    degraded,
    blockedByPolicy,
    network,
  };
  if (options.recordSpan !== false) await recordVet402SpanAttributes(record);
  return record;
}