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
  type EvmLaneIngestResult,
  type EvmLaneRootLeaf,
  type EvmLaneRootsFile,
  ingestEvmLaneRobinhood,
  ROBINHOOD_CAIP2,
} from "./evm-lane-ingest";

export const EVM_LANE_ROBINHOOD_ROOTS_MAX_BYTES = 4 * 1024 * 1024;

export const LOG_TAG_EVM_LANE_INGEST_LAG = "observatory.evm-lane-ingest.lag";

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
  if (!Array.isArray(b.days)) return { ok: false, error: "roots_shape" };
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

/** 公開 roots で record がある最も新しい日（YYYY-MM-DD, UTC 暦日）。 */
export function latestPublishedRecordDay(roots: EvmLaneRootsFile): string | null {
  let max: string | null = null;
  for (const day of roots.days ?? []) {
    if (typeof day.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day.day)) continue;
    for (const leaf of day.leaves ?? []) {
      if (leaf.record) {
        if (!max || day.day > max) max = day.day;
        break;
      }
    }
  }
  return max;
}

export async function maxRobinhoodPurchaseDayUtc(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
): Promise<string | null> {
  const raw = await db.execute(sql`
    SELECT to_char(max(attempted_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d
    FROM x402_l1_purchases WHERE network = ${ROBINHOOD_CAIP2}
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
};

export async function runEvmLaneRobinhoodIngest(
  db: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>,
  roots: EvmLaneRootsFile,
): Promise<EvmLaneRobinhoodIngestRunResult> {
  const ingest = await ingestEvmLaneRobinhood(db, roots);
  const leavesWithoutRecord = countLeavesWithoutRecord(roots);
  const publicLatestDay = latestPublishedRecordDay(roots);
  const dbLatestDay = await maxRobinhoodPurchaseDayUtc(db);
  return { ok: true, ingest, leavesWithoutRecord, publicLatestDay, dbLatestDay };
}

export function leavesWithRecordFromRoots(roots: EvmLaneRootsFile): EvmLaneRootLeaf[] {
  return (roots.days ?? []).flatMap((d) => d.leaves ?? []).filter((l) => l.record);
}