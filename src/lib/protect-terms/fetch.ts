// Fetch the signed seller terms into the one-row copy. The answer path reads the copy (store.ts) and never imports this file:
// the origin verdict comes from the check itself, which would close an import loop.
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { mcpDeps } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { readExternalJson } from "@/lib/net/read-external-response";
import { safeFetch, type SafeFetchOptions } from "@/lib/net/safe-fetch";
import { readOriginTrust, type OriginTrustRead } from "@/lib/protect/trust-view";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { protectTermsFetchEnabled } from "./config";
import { PROTECT_TERMS_WIRE_MAX_BYTES, parseProtectSellerTerms, type DroppedCounts } from "./parse";
import { ensureProtectTermsSnapshotRow, loadProtectTermsSnapshot, type ProtectTermsSnapshotRow } from "./store";

const FETCH_TIMEOUT_MS = 5_000;

function mergeDropped(a: DroppedCounts, b: DroppedCounts): DroppedCounts {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

async function trustForOrigins(
  origins: readonly string[],
  deps: CheckSellerDeps,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const origin of origins) {
    let read: OriginTrustRead | null = null;
    try {
      read = await readOriginTrust({ origin }, deps);
    } catch {
      read = null;
    }
    out[origin] = read?.verdict ?? "UNKNOWN";
  }
  return out;
}

export type ProtectTermsFetchResult =
  | { ok: true; status: number; acceptingNew: boolean; itemCount: number; failStreak: number; alerted: boolean }
  | { ok: false; skipped: true }
  | { ok: false; error: string; status: number; failStreak: number; alerted: boolean };

export type ProtectTermsFetchDeps = {
  fetchImpl?: typeof fetch;
  safeFetchOptions?: SafeFetchOptions;
  checkDeps?: CheckSellerDeps;
  trustForOrigins?: (origins: readonly string[]) => Promise<Record<string, string>>;
  nowSec?: () => number;
};

export async function runProtectTermsFetch(deps: ProtectTermsFetchDeps = {}): Promise<ProtectTermsFetchResult> {
  if (!protectTermsFetchEnabled()) return { ok: false, skipped: true };
  const url = process.env.PROTECT_SELLER_TERMS_URL?.trim();
  if (!url) return { ok: false, error: "unconfigured", status: 503, failStreak: 0, alerted: false };

  const db = getDb();
  if (!db) return { ok: false, error: "database", status: 503, failStreak: 0, alerted: false };
  try {
    await ensureProtectTermsSnapshotRow(db);
  } catch (error) {
    if (isMissingSchemaError(error)) return { ok: false, error: "schema", status: 503, failStreak: 0, alerted: false };
    throw error;
  }

  const nowSec = deps.nowSec?.() ?? Math.floor(Date.now() / 1000);
  const prior = (await loadProtectTermsSnapshot()) ?? {
    acceptingNew: false,
    asOf: null,
    validUntil: null,
    terms: null,
    originTrust: {},
    firstFetchAt: null,
    lastSuccessAt: null,
    failStreak: 0,
    droppedCounts: {},
    alertSentAt: null,
  };

  let json: unknown;
  let httpStatus = 0;
  try {
    const res = await safeFetch(
      url,
      { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
      {
        httpsOnly: true,
        maxRedirects: 2,
        fetchImpl: deps.fetchImpl,
        resolve: deps.safeFetchOptions?.resolve,
        ...deps.safeFetchOptions,
      },
    );
    httpStatus = res.status;
    if (res.status === 503) {
      return await recordProtectTermsFailure(db, prior, "upstream_503", httpStatus);
    }
    if (!res.ok) {
      return await recordProtectTermsFailure(db, prior, `http_${res.status}`, res.status);
    }
    const read = await readExternalJson(res, PROTECT_TERMS_WIRE_MAX_BYTES);
    if (!read.ok) {
      if (read.reason === "too_large") {
        return await recordProtectTermsFailure(db, prior, "oversize", 502);
      }
      logServerErrorSafe("protect-terms.fetch", read.reason);
      return await recordProtectTermsFailure(db, prior, "fetch_error", 503);
    }
    json = read.value;
  } catch (error) {
    logServerErrorSafe("protect-terms.fetch", error);
    return await recordProtectTermsFailure(db, prior, "fetch_error", 503);
  }

  const parsed = parseProtectSellerTerms(json, nowSec);
  if (!parsed.ok) {
    logServerErrorSafe("protect-terms.parse", parsed.reason);
    return await recordProtectTermsFailure(db, prior, parsed.reason, 502);
  }

  const origins = [...new Set(parsed.terms.items.map((i) => i.origin))];
  const originTrust = deps.trustForOrigins
    ? await deps.trustForOrigins(origins)
    : await trustForOrigins(origins, deps.checkDeps ?? mcpDeps());
  const droppedCounts = mergeDropped(prior.droppedCounts, parsed.dropped);

  const nowIso = new Date().toISOString();
  const itemsJson = parsed.acceptingNew ? JSON.stringify(parsed.terms.items) : "[]";
  const trustJson = parsed.acceptingNew ? JSON.stringify(originTrust) : "{}";
  const written = await db.execute(sql`
    UPDATE protect_terms_snapshot SET
      accepting_new = ${parsed.acceptingNew},
      as_of = ${parsed.terms.asOf},
      valid_until = ${parsed.terms.validUntil},
      items = ${itemsJson}::jsonb,
      origin_trust = ${trustJson}::jsonb,
      last_success_at = ${nowIso}::timestamptz,
      fail_streak = 0,
      dropped_counts = ${JSON.stringify(droppedCounts)}::jsonb,
      alert_sent_at = NULL,
      first_fetch_at = coalesce(first_fetch_at, ${nowIso}::timestamptz)
    WHERE id = 1
      AND (as_of IS NULL OR as_of <= ${parsed.terms.asOf})
    RETURNING id
  `);
  const wroteRow = (Array.isArray(written) ? written : ((written as { rows?: unknown[] }).rows ?? [])).length > 0;
  if (!wroteRow) {
    return {
      ok: true,
      status: 200,
      acceptingNew: prior.acceptingNew,
      itemCount: prior.terms?.items.length ?? 0,
      failStreak: prior.failStreak,
      alerted: false,
    };
  }
  return {
    ok: true,
    status: 200,
    acceptingNew: parsed.acceptingNew,
    itemCount: parsed.acceptingNew ? parsed.terms.items.length : 0,
    failStreak: 0,
    alerted: false,
  };
}

async function recordProtectTermsFailure(
  db: NonNullable<ReturnType<typeof getDb>>,
  prior: ProtectTermsSnapshotRow,
  reason: string,
  status: number,
): Promise<ProtectTermsFetchResult> {
  const streak = prior.failStreak + 1;
  const nowIso = new Date().toISOString();
  const alerted = streak === 3 && prior.alertSentAt === null;
  if (alerted) logServerErrorSafe("protect-terms.alert", `fetch failed ${streak} times: ${reason}`);
  await db.execute(sql`
    UPDATE protect_terms_snapshot SET
      fail_streak = ${streak},
      first_fetch_at = coalesce(first_fetch_at, ${nowIso}::timestamptz),
      alert_sent_at = CASE WHEN ${alerted} THEN ${nowIso}::timestamptz ELSE alert_sent_at END
    WHERE id = 1
  `);
  return { ok: false, error: reason, status, failStreak: streak, alerted };
}
