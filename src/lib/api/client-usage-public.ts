// 自社購入（L1 プローブ）とは別系列として、鍵なし API と SDK と MCP の呼び出し件数を日付付きで公開する。
import { sql } from "drizzle-orm";
import { isKeylessLimitCounterClient } from "@/lib/api/client-usage";
import { getDb } from "@/lib/db/client";
import {
  addPublicClientUsageRow,
  callerWeek,
  emptyPublicUsageDay,
  isExcludedPublicClient,
  weeklyExternalFromRows,
  type PublicApiCallerWeek,
  type PublicApiUsageDay,
  type PublicApiUsageWeek,
} from "@/lib/api/client-usage-public-aggregate";
import { utcWeekStart as currentUtcWeekStart } from "@/lib/api/keyless-week";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

export type { PublicApiCallerWeek, PublicApiUsageDay, PublicApiUsageWeek } from "@/lib/api/client-usage-public-aggregate";
export { isExcludedPublicClient, addPublicClientUsageRow, routeBucket, emptyPublicUsageDay } from "@/lib/api/client-usage-public-aggregate";

export type PublicApiUsage = {
  retrievedAt: string;
  byDay: PublicApiUsageDay[];
  /** UTC の月曜始まりの週ごとの外からの呼び出し（数えないものは weeklyExternalNote）。 */
  weeklyExternal: PublicApiUsageWeek[];
  weeklyExternalNote: string;
  /** 週の呼び手の数と上位1の占有率（WO-1）。新しい週が先。 */
  weeklyCallers: PublicApiCallerWeek[];
  weeklyCallersNote: string;
  note: string;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const PUBLIC_API_WEEKLY_EXTERNAL_NOTE =
  "weeklyExternal sums every route in client_usage_daily per UTC week starting Monday, for calls made without an API key, and leaves out: vet402's own monitors and observatory clients, vet402's own site (client site), crawlers (client crawler, or a client containing bot, crawl, spider or slurp), and MCP connection handshakes that call no tool (route mcp:initialize). Rows a crawler sends under a browser-like User-Agent cannot be told apart and stay in. Only whole weeks inside the 90-day window are listed; the current week is still counting.";

export const PUBLIC_API_WEEKLY_CALLERS_NOTE =
  "weeklyCallers counts distinct callers per UTC week starting Monday. keylessCallers counts keyless calls that got an answer on GET /api/v1/check, GET /api/v1/decision, GET /api/v1/resources/{id}/decision and MCP tool calls, as a sha256 of IP and User-Agent with a salt that changes every week. The raw IP and User-Agent are not stored, and the salt and rows are deleted when the week closes. keyedCallers counts API keys with a resource decision in the week, leaving out vet402's own keys. callers adds the two, so one person who calls both with and without a key counts twice. vet402's own monitors, observatory clients, site and crawlers are left out. top1Share is the share of keyless calls that came from the single busiest keyless caller, and is null when per-caller counts were not kept for that week. No caller is named.";

export const PUBLIC_API_USAGE_NOTE =
  "Call counts per UTC day from client_usage_daily, for calls made without an API key. Rows from vet402's own monitors and observatory clients are left out. decision counts GET /api/v1/resources/{id}/decision. check counts GET /api/v1/check, a separate entry point, so it is not part of decision. sdk counts every route called by a client that names itself vet402-sdk/<semver>, and those calls are not counted again under decision or check. mcp counts MCP tool calls (mcp:* routes other than mcp:initialize) from any client. mcpHandshakes counts MCP connections that called no tool (mcp:initialize). Current SDK and MCP releases may not send that User-Agent and then appear as other. These counts are not added to l1.attempts.";

export async function readPublicClientUsage(now: Date = new Date()): Promise<PublicApiUsage> {
  const retrievedAt = now.toISOString();
  const note = PUBLIC_API_USAGE_NOTE;
  const db = getDb();
  if (!db) {
    return {
      retrievedAt,
      byDay: [],
      weeklyExternal: [],
      weeklyExternalNote: PUBLIC_API_WEEKLY_EXTERNAL_NOTE,
      weeklyCallers: [],
      weeklyCallersNote: PUBLIC_API_WEEKLY_CALLERS_NOTE,
      note,
    };
  }

  const windowStart = new Date(now.getTime() - 90 * 86_400_000).toISOString().slice(0, 10);
  const raw = await db.execute(sql`
    SELECT day::text AS day, client, route, count::int AS count
    FROM client_usage_daily
    WHERE day >= ${windowStart}::date
    ORDER BY day ASC, route ASC, client ASC
  `);
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as {
    day: string;
    client: string;
    route: string;
    count: number;
  }[];

  const byDay = new Map<string, PublicApiUsageDay>();
  for (const row of rows) {
    const day = String(row.day);
    if (!DAY_RE.test(day)) continue;
    const client = String(row.client);
    // 日の枠の行（keyless_daily_limit と、2026-12-13 の鍵の作成・同じ日の支払い）は件数を足す前に捨てる。
    // self-monitor と同じく、その行だけの日は作らない。
    if (isExcludedPublicClient(client) || isKeylessLimitCounterClient(client)) continue;
    const slot = byDay.get(day) ?? emptyPublicUsageDay(day);
    byDay.set(day, addPublicClientUsageRow(slot, client, String(row.route), Number(row.count) || 0));
  }

  return {
    retrievedAt,
    byDay: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    weeklyExternal: weeklyExternalFromRows(
      rows.map((r) => ({ day: String(r.day), client: String(r.client), route: String(r.route), count: Number(r.count) || 0 })),
      windowStart,
    ),
    weeklyExternalNote: PUBLIC_API_WEEKLY_EXTERNAL_NOTE,
    weeklyCallers: await readWeeklyCallers(db, windowStart),
    weeklyCallersNote: PUBLIC_API_WEEKLY_CALLERS_NOTE,
    note,
  };
}

type Db = NonNullable<ReturnType<typeof getDb>>;

/** 表や列が無い DB（SQL を当てる前）でも state を 500 にしない。読めなかった部分は空か null。 */
async function tryRows<T>(run: () => Promise<unknown>): Promise<T[] | null> {
  try {
    return rowsOf<T>(await run());
  } catch (error) {
    if (isMissingSchemaError(error)) return null;
    throw error;
  }
}

/** 週の呼び手（WO-1）。閉じた週は keyless_caller_weekly、閉じていない週は keyless_caller_days から読む。 */
export async function readWeeklyCallers(db: Db, windowStart: string): Promise<PublicApiCallerWeek[]> {
  const currentWeek = currentUtcWeekStart();
  type Keyless = { week_start: string; callers: number; total_calls: number | null; top1_calls: number | null };

  const closed =
    (await tryRows<Keyless>(() =>
      db.execute(sql`SELECT week_start::text, callers::int, total_calls::int, top1_calls::int
                     FROM keyless_caller_weekly WHERE week_start >= ${windowStart}::date`),
    )) ??
    (await tryRows<Keyless>(() =>
      db.execute(sql`SELECT week_start::text, callers::int, NULL::int AS total_calls, NULL::int AS top1_calls
                     FROM keyless_caller_weekly WHERE week_start >= ${windowStart}::date`),
    )) ??
    [];

  const openWeeks =
    (await tryRows<Keyless>(() =>
      db.execute(sql`SELECT week_start::text, count(*)::int AS callers, sum(c)::int AS total_calls, max(c)::int AS top1_calls
                     FROM (SELECT week_start, caller_hash, sum(calls) AS c FROM keyless_caller_days GROUP BY 1, 2) s
                     GROUP BY week_start`),
    )) ??
    (await tryRows<Keyless>(() =>
      db.execute(sql`SELECT week_start::text, count(DISTINCT caller_hash)::int AS callers,
                            NULL::int AS total_calls, NULL::int AS top1_calls
                     FROM keyless_caller_days GROUP BY week_start`),
    )) ??
    [];

  const keyed =
    (await tryRows<{ week_start: string; keys: number }>(() =>
      db.execute(sql`SELECT date_trunc('week', du.day)::date::text AS week_start, count(DISTINCT du.api_key_id)::int AS keys
                     FROM decision_usage_daily du
                     LEFT JOIN api_keys ak ON ak.id = du.api_key_id
                     WHERE du.day >= ${windowStart}::date
                       AND du.count > 0
                       AND COALESCE(ak.owner_relation, du.relation_snapshot) IS DISTINCT FROM 'self'
                     GROUP BY 1`),
    )) ?? [];

  const keylessByWeek = new Map<string, Keyless>();
  for (const r of closed) keylessByWeek.set(String(r.week_start), r);
  for (const r of openWeeks) if (!keylessByWeek.has(String(r.week_start))) keylessByWeek.set(String(r.week_start), r);
  const keyedByWeek = new Map(keyed.map((r) => [String(r.week_start), Number(r.keys) || 0]));

  const weeks = new Set<string>([...keylessByWeek.keys(), ...keyedByWeek.keys()]);
  return [...weeks]
    .filter((w) => DAY_RE.test(w) && w >= windowStart)
    .sort((a, b) => b.localeCompare(a))
    .map((w) => {
      const k = keylessByWeek.get(w);
      return callerWeek({
        weekStart: w,
        keylessCallers: Number(k?.callers) || 0,
        keyedCallers: keyedByWeek.get(w) ?? 0,
        totalCalls: k?.total_calls ?? null,
        top1Calls: k?.top1_calls ?? null,
        inProgress: w >= currentWeek,
      });
    });
}
