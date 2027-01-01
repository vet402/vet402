import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { protectTermsFetchEnabled } from "./config";
import type { DroppedCounts } from "./parse";
import type { ProtectTerms } from "./match";

const READ_TIMEOUT_MS = 300;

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