/**
 * Shared GET /find for quoteFindAndBuy and buyFindAndBuy with plain_get + max_usd filters.
 */
import { normalizeFindBuySource, type FindBuySource } from "./find-buy-job.js";
import { clientIdentityHeaders } from "./user-agent.js";
import { CHAIN_PROFILES } from "./chain-profile.js";

export const MAX_FIND_BUY_CANDIDATES = 3;

const BASE_PROFILE = CHAIN_PROFILES.base;
const DEFAULT_API_URL = "https://vet402.com/api/v1";

export type FindLeftOut = {
  not_get: number;
  input_required: number;
  unknown: number;
  bad_amount: number;
  over_max: number;
};

export type FindBuyCandidatesOptions = {
  apiUrl?: string;
  fetch?: typeof fetch;
  checkTimeoutMs: number;
  maxCandidates?: number;
};

export type FindBuyCandidatesOk = {
  status: "ok";
  urls: string[];
  protectRefund: "unknown" | "available" | "none";
  leftOut?: FindLeftOut;
};

export type FindBuyCandidatesResult = FindBuyCandidatesOk | { status: "unavailable" };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Micro-USD to a decimal USD string without floating point (10000n → "0.01"). */
export function microsToMaxUsdDecimal(micros: bigint): string {
  if (micros <= 0n) return "0";
  const whole = micros / 1_000_000n;
  const frac = micros % 1_000_000n;
  let fracStr = frac.toString().padStart(6, "0");
  while (fracStr.endsWith("0") && fracStr.length > 0) fracStr = fracStr.slice(0, -1);
  return fracStr.length === 0 ? `${whole}` : `${whole}.${fracStr}`;
}

function rowsOf(body: Record<string, unknown>): string[] {
  if (!Array.isArray(body.alternatives)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of body.alternatives) {
    if (!isObject(row) || typeof row.url !== "string") continue;
    try {
      const u = new URL(row.url);
      if (u.protocol !== "https:") continue;
      if (u.username || u.password) continue;
      u.hash = "";
      const key = u.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    } catch {
      /* skip */
    }
  }
  return out;
}

function parseProtectRefund(body: Record<string, unknown>): FindBuyCandidatesOk["protectRefund"] {
  const raw = body.protect_refund ?? body.protectRefund;
  if (raw === "available" || raw === "none") return raw;
  return "unknown";
}

function nonNegativeInt(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || !Number.isInteger(v)) return null;
  return v;
}

function parseLeftOut(body: Record<string, unknown>): FindLeftOut | undefined {
  const raw = body.left_out ?? body.leftOut;
  if (!isObject(raw)) return undefined;
  const not_get = nonNegativeInt(raw.not_get);
  const input_required = nonNegativeInt(raw.input_required);
  const unknown = nonNegativeInt(raw.unknown);
  const bad_amount = nonNegativeInt(raw.bad_amount);
  const over_max = nonNegativeInt(raw.over_max);
  if (
    not_get === null ||
    input_required === null ||
    unknown === null ||
    bad_amount === null ||
    over_max === null
  ) {
    return undefined;
  }
  return { not_get, input_required, unknown, bad_amount, over_max };
}

/** User-facing hint when find returns no payable rows and left_out explains why. */
export function summarizeFindEmptyFromLeftOut(leftOut: FindLeftOut | undefined): string | undefined {
  if (leftOut === undefined) return undefined;
  const blocked = leftOut.input_required + leftOut.unknown + leftOut.not_get;
  if (blocked > 0) {
    return `${blocked} sellers for this job need input, are not GET, or have unclear input requirements. List them with find, then buy with safe_pay using the URL and input.`;
  }
  if (leftOut.over_max > 0) {
    return `${leftOut.over_max} sellers for this job ask above your cap.`;
  }
  return undefined;
}

export async function findBuyCandidates(
  source: FindBuySource,
  capMicros: bigint,
  options: FindBuyCandidatesOptions,
): Promise<FindBuyCandidatesResult> {
  let norm;
  try {
    norm = normalizeFindBuySource(source);
  } catch {
    return { status: "unavailable" };
  }
  const wanted = options.maxCandidates ?? MAX_FIND_BUY_CANDIDATES;
  if (!Number.isFinite(wanted) || wanted < 1 || wanted > MAX_FIND_BUY_CANDIDATES) {
    return { status: "unavailable" };
  }
  const maxCandidates = Math.trunc(wanted);

  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
  const params = new URLSearchParams();
  params.set(norm.kind, norm.value);
  params.set("pay_network", BASE_PROFILE.network);
  params.set("pay_asset", BASE_PROFILE.asset);
  params.set("call", "plain_get");
  params.set("max_usd", microsToMaxUsdDecimal(capMicros));

  let found: Response;
  try {
    found = await fetchFn(`${apiBase}/find?${params.toString()}`, {
      method: "GET",
      headers: clientIdentityHeaders(),
      signal: AbortSignal.timeout(options.checkTimeoutMs),
    });
  } catch {
    return { status: "unavailable" };
  }
  if (!found.ok) return { status: "unavailable" };
  const parsed = (await found.json().catch(() => null)) as unknown;
  if (!isObject(parsed)) return { status: "unavailable" };
  if (parsed.call !== "plain_get") return { status: "unavailable" };

  const protectRefund = parseProtectRefund(parsed);
  const leftOut = parseLeftOut(parsed);
  const urls = rowsOf(parsed).slice(0, maxCandidates);
  return {
    status: "ok",
    urls,
    protectRefund,
    ...(leftOut === undefined ? {} : { leftOut }),
  };
}