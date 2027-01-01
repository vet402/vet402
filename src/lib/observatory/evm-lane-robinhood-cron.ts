// ============================================================
// Robinhood EVM レーン公開 roots の定時取り込み（vet402-delivery robinhood.json）。
// 入口: fetchPublicRobinhoodRoots、runEvmLaneRobinhoodIngest。
// ============================================================
import { sql } from "drizzle-orm";
import { readExternalJson } from "@/lib/net/read-external-response";
import { safeFetch } from "@/lib/net/safe-fetch";
import { EXTERNAL_LEDGER_FETCH_TIMEOUT_MS, VET402_DELIVERY_ROBINHOOD_ROOTS_URL } from "@/lib/settlements/payer-external-ledgers";
import { timeoutSignal } from "@/lib/util/timeout-signal";
import {
  EVM_LANE_ROOTS_KIND,
  evmLaneRecordInstantMs,
  type EvmLaneIngestResult,
  type EvmLaneRootLeaf,
  type EvmLaneRootsFile,
  ingestEvmLaneRobinhood,
  ROBINHOOD_CAIP2,
  validateEvmLanePurchaseRecord,
} from "./evm-lane-ingest";

export const EVM_LANE_ROBINHOOD_ROOTS_MAX_BYTES = 4 * 1024 * 1024;

export const LOG_TAG_EVM_LANE_INGEST_LAG = "observatory.evm-lane-ingest.lag";
export const LOG_TAG_EVM_LANE_INGEST_INVALID_NEWEST = "observatory.evm-lane-ingest.invalid_newest";

export type RobinhoodRootsFetchError =
  | "fetch_failed"
  | "not_https"
  | "redirect"
  | "http_not_ok"
  | "too_large"
  | "invalid_json"
  | "read_failed"
  | "roots_shape"
  | "timeout";

export type FetchRobinhoodRootsResult =
  | { ok: true; roots: EvmLaneRootsFile }
  | { ok: false; error: RobinhoodRootsFetchError; detail?: string };

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function robinhoodSafeFetch(url: string, init?: RequestInit): Promise<Response> {
  return safeFetch(url, { ...init, redirect: "manual", cache: "no-store" }, { httpsOnly: true, maxRedirects: 0 });
}

export function parseRobinhoodRootsBody(body: unknown): { ok: true; roots: EvmLaneRootsFile } | { ok: false; error: "roots_shape" } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "roots_shape" };
  const b = body as Record<string, unknown>;
  if (b.kind !== EVM_LANE_ROOTS_KIND) return { ok: false, error: "roots_shape" };
  if (b.lane !== "robinhood") return { ok: false, error: "roots_shape" };
  if (b.chain !== ROBINHOOD_CAIP2) return { ok: false, error: "roots_shape" };
  if (!Array.isArray(b.days) || b.days.length === 0) return { ok: false, error: "roots_shape" };
  for (const day of b.days) {
    if (typeof day !== "object" || day === null || Array.isArray(day)) return { ok: false, error: "roots_shape" };
    const d = day as Record<string, unknown>;
    if (typeof d.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return { ok: false, error: "roots_shape" };
    if (!Array.isArray(d.leaves)) return { ok: false, error: "roots_shape" };
    for (const leaf of d.leaves) {
      if (typeof leaf !== "object" || leaf === null || Array.isArray(leaf)) return { ok: false, error: "roots_shape" };
    }
  }
  return { ok: true, roots: body as EvmLaneRootsFile };
}

export async function fetchPublicRobinhoodRoots(
  opts: {
    url?: string;
    timeoutMs?: number;
    fetchImpl?: FetchImpl;
  } = {},
): Promise<FetchRobinhoodRootsResult> {
  const url = opts.url ?? VET402_DELIVERY_ROBINHOOD_ROOTS_URL;
  const timeoutMs = opts.timeoutMs ?? EXTERNAL_LEDGER_FETCH_TIMEOUT_MS;
  if (!url.startsWith("https://")) return { ok: false, error: "not_https" };
  const fetchImpl = opts.fetchImpl ?? robinhoodSafeFetch;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      signal: timeoutSignal(timeoutMs),
      headers: { accept: "application/json" },
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name === "AbortError" || name === "TimeoutError") return { ok: false, error: "timeout" };
    return { ok: false, error: "fetch_failed", detail: e instanceof Error ? e.message.slice(0, 120) : String(e) };
  }
  if (res.status >= 300 && res.status < 400) return { ok: false, error: "redirect", detail: `HTTP ${res.status}` };
  if (res.status !== 200) return { ok: false, error: "http_not_ok", detail: `HTTP ${res.status}` };
  const parsed = await readExternalJson(res, EVM_LANE_ROBINHOOD_ROOTS_MAX_BYTES);
  if (!parsed.ok) return { ok: false, error: parsed.reason };
  const roots = parseRobinhoodRootsBody(parsed.value);
  if (!roots.ok) return { ok: false, error: roots.error };
  return { ok: true, roots: roots.roots };
}

/** 葉に record が無い件数（売り手通知前の失敗）。店名は答えに載せない。 */
export function countLeavesWithoutRecord(roots: EvmLaneRootsFile): number {
  let n = 0;
  for (const day of roots.days ?? []) {
    for (const leaf of day.leaves ?? []) {
      if (!leaf.record) n++;
    }
  }
  return n;
}

/** 妥当な record の `at` から見た UTC 暦日の最大（親の day 欄は使わない）。 */
export function latestPublishedRecordDay(roots: EvmLaneRootsFile): string | null {
  let max: string | null = null;
  for (const day of roots.days ?? []) {
    for (const leaf of day.leaves ?? []) {
      if (!leaf.record) continue;
      const v = validateEvmLanePurchaseRecord(leaf.record);
      if (!v.ok) continue;
      const utcDay = new Date(evmLaneRecordInstantMs(v.record.at)!).toISOString().slice(0, 10);
      if (!max || utcDay > max) max = utcDay;
    }
  }
  return max;
}

/** 妥当でない record が、妥当な最新 UTC 日より新しい暦日にあるときだけ、その最大暦日。 */
export function newestInvalidRecordDay(roots: EvmLaneRootsFile): string | null {
  const validMax = latestPublishedRecordDay(roots);
  if (validMax === null) return null;
  let maxInvalid: string | null = null;
  for (const day of roots.days ?? []) {
    const parentDay = typeof day.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.day) ? day.day : null;
    for (const leaf of day.leaves ?? []) {
      if (!leaf.record) continue;
      const v = validateEvmLanePurchaseRecord(leaf.record);
      if (v.ok) continue;
      const ms =
        typeof leaf.record === "object" &&
        leaf.record !== null &&
        typeof (leaf.record as { at?: unknown }).at === "string"
          ? evmLaneRecordInstantMs((leaf.record as { at: string }).at)
          : null;
      const utcDay = ms !== null ? new Date(ms).toISOString().slice(0, 10) : parentDay;
      if (!utcDay || utcDay <= validMax) continue;
      if (!maxInvalid || utcDay > maxInvalid) maxInvalid = utcDay;
    }
  }
  return maxInvalid;
}

export async function maxRobinhoodPurchaseDayUtc(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
): Promise<string | null> {
  const raw = await db.execute(sql`
    SELECT to_char(max(attempted_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d
    FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
    -- blind-allow: lag check for the ingest cron, returns one UTC day and no row, not a public reader
  `);
  const row = (Array.isArray(raw) ? raw[0] : (raw as unknown as { rows: { d: string | null }[] }).rows[0]) as { d: string | null };
  return row?.d ?? null;
}

export function robinhoodIngestStillLagging(publicLatestDay: string, dbLatestDay: string | null): boolean {
  if (!dbLatestDay) return true;
  return publicLatestDay > dbLatestDay;
}

export type EvmLaneRobinhoodIngestRunResult = {
  ok: true;
  ingest: EvmLaneIngestResult;
  leavesWithoutRecord: number;
  publicLatestDay: string | null;
  dbLatestDay: string | null;
  newestInvalidDay: string | null;
};

export async function runEvmLaneRobinhoodIngest(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
  roots: EvmLaneRootsFile,
): Promise<EvmLaneRobinhoodIngestRunResult> {
  const ingest = await ingestEvmLaneRobinhood(db, roots);
  const leavesWithoutRecord = countLeavesWithoutRecord(roots);
  const publicLatestDay = latestPublishedRecordDay(roots);
  const dbLatestDay = await maxRobinhoodPurchaseDayUtc(db);
  const newestInvalidDay = newestInvalidRecordDay(roots);
  return { ok: true, ingest, leavesWithoutRecord, publicLatestDay, dbLatestDay, newestInvalidDay };
}

export function leavesWithRecordFromRoots(roots: EvmLaneRootsFile): EvmLaneRootLeaf[] {
  return (roots.days ?? []).flatMap((d) => d.leaves ?? []).filter((l) => l.record);
}