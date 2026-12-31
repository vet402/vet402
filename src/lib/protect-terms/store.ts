import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { mcpDeps } from "@/lib/mcp/deps";
import { readExternalJson } from "@/lib/net/read-external-response";
import { safeFetch, type SafeFetchOptions } from "@/lib/net/safe-fetch";
import { readOriginTrust, type OriginTrustRead } from "@/lib/protect/trust-view";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { protectTermsFetchEnabled } from "./config";
import {
  PROTECT_TERMS_WIRE_MAX_BYTES,
  parseProtectSellerTerms,
  type DroppedCounts,
} from "./parse";
import type { ProtectTerms } from "./match";

const READ_TIMEOUT_MS = 300;
const FETCH_TIMEOUT_MS = 5_000;

export type ProtectTermsSnapshotRow = {
  acceptingNew: boolean;
  asOf: number | null;
  validUntil: number | null;
  terms: ProtectTerms | null;
  originTrust: Readonly<Record<string, string>>;
  firstFetchAt: Date | null;
  lastSuccessAt: Date | null;
  failStreak: number;
  droppedCounts: DroppedCounts;
  alertSentAt: Date | null;
};

type RowDb = {
  accepting_new: boolean;
  as_of: string | null;
  valid_until: string | null;
  items: unknown;
  origin_trust: unknown;
  first_fetch_at: Date | null;
  last_success_at: Date | null;
  fail_streak: number;
  dropped_counts: unknown;
  alert_sent_at: Date | null;
};

function mapRow(raw: RowDb | undefined): ProtectTermsSnapshotRow | null {
  if (!raw) return null;
  const asOf = raw.as_of !== null ? Number(raw.as_of) : null;
  const validUntil = raw.valid_until !== null ? Number(raw.valid_until) : null;
  const items = Array.isArray(raw.items) ? (raw.items as ProtectTerms["items"]) : [];
  let terms: ProtectTerms | null = null;
  const fresh = validUntil !== null && validUntil * 1000 > Date.now();
  if (asOf !== null && validUntil !== null && fresh) {
    terms = { asOf, validUntil, items };
  } else if (!raw.accepting_new && asOf === null) {
    terms = null;
  }
  const originTrust =
    raw.origin_trust && typeof raw.origin_trust === "object" && !Array.isArray(raw.origin_trust)
      ? (raw.origin_trust as Record<string, string>)
      : {};
  const droppedCounts =
    raw.dropped_counts && typeof raw.dropped_counts === "object" && !Array.isArray(raw.dropped_counts)
      ? (raw.dropped_counts as DroppedCounts)
      : {};
  return {
    acceptingNew: raw.accepting_new,
    asOf,
    validUntil,
    terms,
    originTrust,
    firstFetchAt: raw.first_fetch_at ? new Date(raw.first_fetch_at as string | Date) : null,
    lastSuccessAt: raw.last_success_at ? new Date(raw.last_success_at as string | Date) : null,
    failStreak: raw.fail_streak,
    droppedCounts,
    alertSentAt: raw.alert_sent_at ? new Date(raw.alert_sent_at as string | Date) : null,
  };
}

async function readRow(db: NonNullable<ReturnType<typeof getDb>>): Promise<ProtectTermsSnapshotRow | null> {
  const raw = await Promise.race([
    db.execute(sql`
      SELECT accepting_new, as_of, valid_until, items, origin_trust,
             first_fetch_at, last_success_at, fail_streak, dropped_counts, alert_sent_at
      FROM protect_terms_snapshot WHERE id = 1
    `),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("protect_terms_read_timeout")), READ_TIMEOUT_MS)),
  ]);
  const row = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? []))[0] as RowDb | undefined;
  return mapRow(row);
}

export async function loadProtectTermsSnapshot(): Promise<ProtectTermsSnapshotRow | null> {
  if (!protectTermsFetchEnabled()) return null;
  const db = getDb();
  if (!db) return null;
  try {
    return await readRow(db);
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    logServerErrorSafe("protect-terms.load", error);
    return null;
  }
}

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

/** Freshness for deep health (FETCH on only). */
export async function protectTermsMonitorStale(nowMs = Date.now()): Promise<"ok" | "stale" | "off" | "unconfigured"> {
  if (!protectTermsFetchEnabled()) return "off";
  const row = await loadProtectTermsSnapshot();
  if (!row) return "unconfigured";
  const anchor = row.lastSuccessAt ?? row.firstFetchAt;
  if (!anchor) return "stale";
  const ageMs = nowMs - anchor.getTime();
  if (ageMs > 61 * 60_000) return "stale";
  return "ok";
}

export function protectTermsMonitorOkAtAgeMs(ageMs: number): boolean {
  return ageMs <= 59 * 60_000;
}

export async function ensureProtectTermsSnapshotRow(db: NonNullable<ReturnType<typeof getDb>>): Promise<void> {
  await db.execute(sql`
    INSERT INTO protect_terms_snapshot (id) VALUES (1) ON CONFLICT (id) DO NOTHING
  `);
}