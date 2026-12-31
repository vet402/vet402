import type { SellerHostLimit } from "@/lib/diagnose/host-limit";
import { sellerHostRateLimit, SELLER_HOST_LIMIT } from "@/lib/diagnose/host-limit";
import { diagnoseLive, type DiagnoseLiveInput } from "@/lib/diagnose/diagnose";
import { PROTECT_SIGNUP_GENERIC_ERROR, PROTECT_SIGNUP_NOT_OPEN } from "@/lib/protect-signup/copy";
import { readProtectRegistration, type ProtectRegistrationView } from "@/lib/protect-signup/snapshot";
import { protectSignupApiUrlErrorMessage } from "@/lib/protect-signup/api-url-error";
import { originFromApiUrl } from "@/lib/protect-signup/origin";
import type { RelayFetch } from "@/lib/protect-signup/relay";
import { PROTECT_SIGNUP_RELAY_TIMEOUT_MS } from "@/lib/protect-signup/relay";
import { protectSignupRead402IpLimit, type Read402IpLimit } from "@/lib/protect-signup/read402-limits";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";

export type Read402Deps = Pick<DiagnoseLiveInput, "fetchImpl" | "resolve" | "now" | "dbPresent" | "catalogLookup" | "timeoutMs"> & {
  hostLimit?: SellerHostLimit;
  ipLimit?: Read402IpLimit;
  snapshotFetch?: RelayFetch;
  snapshotUrl?: string | null;
};

export type Read402Ok = {
  ok: true;
  httpStatus: number | null;
  read_402: boolean;
  registration: ProtectRegistrationView;
  origin: string;
};

export type Read402Out =
  | Read402Ok
  | {
      ok: false;
      status: number;
      error: "invalid_url" | "rate_limited" | "unavailable" | "no_402";
      message: string;
      retryAfter?: number;
    };

function readMethodOf(raw: string | undefined): "GET" | "POST" | null {
  const m = (raw ?? "GET").trim().toUpperCase();
  if (m === "GET" || m === "POST") return m;
  return null;
}

export async function handleProtectSignupRead402(
  urlRaw: string,
  clientIp: string,
  methodRaw: string | undefined,
  deps: Read402Deps = {},
): Promise<Read402Out> {
  const method = readMethodOf(methodRaw);
  if (!method) {
    return { ok: false, status: 400, error: "invalid_url", message: "method must be GET or POST." };
  }
  const trimmed = urlRaw.trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: "invalid_url", message: "url must be https." };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        status: 400,
        error: "invalid_url",
        message: "url must not include a username or password.",
      };
    }
  } catch {
    return { ok: false, status: 400, error: "invalid_url", message: "url must be https." };
  }
  if (!isHttpsAbsoluteUrl(trimmed)) {
    return { ok: false, status: 400, error: "invalid_url", message: protectSignupApiUrlErrorMessage(trimmed) };
  }
  const origin = originFromApiUrl(trimmed);
  if (!origin) {
    return { ok: false, status: 400, error: "invalid_url", message: protectSignupApiUrlErrorMessage(trimmed) };
  }
  const ipLimit = deps.ipLimit ?? protectSignupRead402IpLimit;
  const ipGate = await ipLimit(clientIp);
  if (!ipGate.allowed) {
    if (ipGate.unavailable) {
      return {
        ok: false,
        status: 503,
        error: "unavailable",
        message: "vet402 could not count its reads of this seller host, so it did not read it.",
        retryAfter: ipGate.retryAfter ?? 60,
      };
    }
    return {
      ok: false,
      status: 429,
      error: "rate_limited",
      message: PROTECT_SIGNUP_GENERIC_ERROR,
      retryAfter: ipGate.retryAfter ?? 60,
    };
  }
  const hostLimit = deps.hostLimit ?? sellerHostRateLimit;
  const limited = await hostLimit(new URL(trimmed).hostname);
  if (!limited.allowed) {
    if (limited.unavailable) {
      return {
        ok: false,
        status: 503,
        error: "unavailable",
        message: "vet402 could not count its reads of this seller host, so it did not read it.",
        retryAfter: limited.retryAfter ?? 60,
      };
    }
    return {
      ok: false,
      status: 429,
      error: "rate_limited",
      message: `vet402 reads one seller host up to ${SELLER_HOST_LIMIT} times a minute, counted across callers.`,
      retryAfter: limited.retryAfter ?? 60,
    };
  }
  const live = await diagnoseLive({
    url: urlRaw,
    method,
    ...deps,
    timeoutMs: deps.timeoutMs ?? PROTECT_SIGNUP_RELAY_TIMEOUT_MS,
  });
  if (!live.ok) {
    return { ok: false, status: 400, error: "invalid_url", message: "url blocked." };
  }
  const httpStatus = live.body.http_status;
  const read_402 = httpStatus === 402;
  const snap = await readProtectRegistration(origin, {
    fetch: deps.snapshotFetch,
    snapshotUrl: deps.snapshotUrl,
    timeoutMs: deps.timeoutMs ?? PROTECT_SIGNUP_RELAY_TIMEOUT_MS,
  });
  if (!snap.ok) {
    return {
      ok: false,
      status: 503,
      error: "unavailable",
      message: snap.reason === "unconfigured" ? PROTECT_SIGNUP_NOT_OPEN : PROTECT_SIGNUP_GENERIC_ERROR,
    };
  }
  return { ok: true, httpStatus, read_402, registration: snap.view, origin };
}