// ============================================================
// HealthStatus、shouldRecordSnapshot、SnapshotMeta、recordHealthSnapshotIfDue、DaySummary、HealthSnapshotRow、PublicHealthCause、publicCausesFromSnapshotDetail、ほか 13 個 を export する。
// 入口: HealthStatus、shouldRecordSnapshot、SnapshotMeta、recordHealthSnapshotIfDue、DaySummary、HealthSnapshotRow、PublicHealthCause、publicCausesFromSnapshotDetail、topPublicCausesForDay、sevenUtcDaysEndingYesterday、rollupSevenDaySamples、summarizeByDay、ほか 9 個。
// ============================================================
import { asc, desc, gte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { healthSnapshots } from "@/lib/db/schema";
import { instanceId } from "./instance-id";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type HealthStatus = "ok" | "degraded" | "error";

const THROTTLE_MS = 5 * 60 * 1000;

/**
 * Pure decision: should a new row be written? Real traffic supplies the
 * sampling interval (see the table's own header comment for why there is no
 * cron), so this exists to keep an active site's table from growing one row
 * per request — a status change always writes immediately (an outage must
 * not wait up to 5 minutes to appear), otherwise at most once per THROTTLE_MS.
 */
export function shouldRecordSnapshot(params: {
  now: Date;
  lastSnapshot: { checkedAt: Date; status: string; detail?: string | null } | null;
  currentStatus: HealthStatus;
  currentDetail?: string | null;
}): boolean {
  const { now, lastSnapshot, currentStatus, currentDetail } = params;
  if (!lastSnapshot) return true;
  if (lastSnapshot.status !== currentStatus) return true;
  // 2026-09-08: detail が変わったときも書く。ただし **status が ok でないときだけ**。
  //
  // なぜ条件付きか。ok が続く平常時は全リクエストの大半で、そこで detail の変化
  // （fresh↔cached はリクエスト毎に揺れる）を書き込み条件にすると、表が
  // 1 リクエスト 1 行に膨らむ。これはこの関数が存在する理由そのものに反する。
  //
  // なぜ非 ok では書くか。障害中こそ「scoring が落ちていたのが payee に移った」
  // という遷移が要る情報で、5 分の絞り込みはそれを丸ごと落とす。障害は
  // failure TTL（15 秒）で自己制限がかかるうえ、detail は低カーディナリティに
  // 作ってある——可変値（レイテンシ・インスタンス）は**別列**にあり、
  // ここでは比較しない。だから非 ok でも行数は probe 名 × 状態 × 原因タグで頭打ちになる。
  if (currentStatus !== "ok" && (lastSnapshot.detail ?? null) !== (currentDetail ?? null)) {
    return true;
  }
  return now.getTime() - lastSnapshot.checkedAt.getTime() >= THROTTLE_MS;
}

/**
 * 判定に付随する、公開しない観測値（2026-09-08 追加）。
 * 省略されたときは列が NULL のまま残る——欠測を欠測として残すのが正しい。
 */
export type SnapshotMeta = {
  /** `scoring=... ; payee=...` の 1 行。src/lib/health/probe-detail.ts が組む。 */
  detail?: string | null;
  /** その判定にかかった実測ミリ秒。 */
  latencyMs?: number | null;
};

/**
 * detail / latency_ms / instance を書く現行の経路。
 * 新列がまだ無い DB では undefined_column(42703) で落ちる——呼び出し側が拾う。
 */
async function insertDetailedSnapshot(
  db: NonNullable<ReturnType<typeof getDb>>,
  status: HealthStatus,
  detail: string | null,
  latencyMs: number | null,
): Promise<void> {
  const [last] = await db
    .select({
      checkedAt: healthSnapshots.checkedAt,
      status: healthSnapshots.status,
      detail: healthSnapshots.detail,
    })
    .from(healthSnapshots)
    .orderBy(desc(healthSnapshots.checkedAt))
    .limit(1);
  if (
    !shouldRecordSnapshot({
      now: new Date(),
      lastSnapshot: last ?? null,
      currentStatus: status,
      currentDetail: detail,
    })
  ) {
    return;
  }
  await db.insert(healthSnapshots).values({
    status,
    detail,
    latencyMs,
    // 呼び出し側から渡さない。この行を書いている当のインスタンスの値でなければ
    // 意味が無く、引数にすると別のインスタンスの値を渡せてしまう。
    instance: instanceId(),
  });
}

/** 2026-08-15 時点の形。ALTER を流す前の本番でも /status を空にしないための退避。 */
async function insertLegacySnapshot(
  db: NonNullable<ReturnType<typeof getDb>>,
  status: HealthStatus,
): Promise<void> {
  const [last] = await db
    .select({ checkedAt: healthSnapshots.checkedAt, status: healthSnapshots.status })
    .from(healthSnapshots)
    .orderBy(desc(healthSnapshots.checkedAt))
    .limit(1);
  if (!shouldRecordSnapshot({ now: new Date(), lastSnapshot: last ?? null, currentStatus: status })) {
    return;
  }
  await db.insert(healthSnapshots).values({ status });
}

/**
 * Fire-and-forget from GET /api/health. Never throws into the caller's response.
 *
 * 2026-09-08: コードのデプロイと ALTER の適用は同時にならない（適用は運用者の
 * 判断で別に走る）。新列を書く INSERT はその窓の間 undefined_column で落ちる。
 * 落ちたまま諦めると /status がその期間だけ空白になる——**壊れているのは
 * 記録の詳しさであって、記録する価値ではない**。だから旧い形で 1 度だけ書き直す。
 * 表そのものが無いとき（初回デプロイ）は退避も missing-schema になり、黙って諦める。
 */
export async function recordHealthSnapshotIfDue(
  status: HealthStatus,
  meta: SnapshotMeta = {},
): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    await insertDetailedSnapshot(db, status, meta.detail ?? null, meta.latencyMs ?? null);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    try {
      await insertLegacySnapshot(db, status);
    } catch (fallbackError) {
      if (isMissingSchemaError(fallbackError)) return; // cold start — 表がまだ無い
      throw fallbackError;
    }
  }
}

export type DaySummary = {
  /** UTC calendar day, YYYY-MM-DD. */
  date: string;
  total: number;
  ok: number;
  degraded: number;
  error: number;
  /** Public cause labels on degraded samples this day (at most 2, most frequent first). */
  causes: string[];
};

export type HealthSnapshotRow = {
  checkedAt: Date;
  status: string;
  detail?: string | null;
};

const PUBLIC_CAUSE_LABELS = [
  "score input slow (feedback)",
  "score input slow (wallet)",
  "score input slow (sybil)",
  "payee lookup slow",
  "other",
] as const;

export type PublicHealthCause = (typeof PUBLIC_CAUSE_LABELS)[number];

/**
 * Maps health_snapshots.detail to public cause labels. Never returns raw detail tokens.
 * scoring-probe.ts 同様、内部の詳細は公開しない。
 */
export function publicCausesFromSnapshotDetail(detail: string | null | undefined): PublicHealthCause[] {
  if (!detail) return ["other"];
  const text = detail.toLowerCase();
  const out = new Set<PublicHealthCause>();
  if (text.includes("feedback_stats_unavailable")) out.add("score input slow (feedback)");
  if (text.includes("wallet_metrics_unavailable")) out.add("score input slow (wallet)");
  if (text.includes("sybil_checks_unavailable")) out.add("score input slow (sybil)");
  if (/payee=(degraded|error)\b/.test(text)) out.add("payee lookup slow");
  if (out.size === 0) out.add("other");
  return [...out];
}

/** Top public cause labels across degraded rows in one UTC day (at most 2). */
export function topPublicCausesForDay(rows: readonly Pick<HealthSnapshotRow, "status" | "detail">[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.status !== "degraded") continue;
    for (const label of publicCausesFromSnapshotDetail(row.detail)) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([label]) => label);
}

/** UTC calendar days from yesterday back through seven days (inclusive), oldest first. */
export function sevenUtcDaysEndingYesterday(now: Date): string[] {
  const days: string[] = [];
  for (let i = 7; i >= 1; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

export function rollupSevenDaySamples(
  days: readonly DaySummary[],
  windowDates: readonly string[],
): { total: number; degraded: number; error: number } {
  const window = new Set(windowDates);
  let total = 0;
  let degraded = 0;
  let error = 0;
  for (const d of days) {
    if (!window.has(d.date)) continue;
    total += d.total;
    degraded += d.degraded;
    error += d.error;
  }
  return { total, degraded, error };
}

/**
 * Buckets snapshots into UTC calendar days. A day with zero rows is simply
 * absent from the result — never synthesized as 100% (or any other number).
 * /status must read "absent" as "not observed", not as "was fine".
 */
export function summarizeByDay(rows: readonly HealthSnapshotRow[]): DaySummary[] {
  const byDay = new Map<string, { summary: DaySummary; rows: HealthSnapshotRow[] }>();
  for (const row of rows) {
    const date = row.checkedAt.toISOString().slice(0, 10);
    let bucket = byDay.get(date);
    if (!bucket) {
      bucket = {
        summary: { date, total: 0, ok: 0, degraded: 0, error: 0, causes: [] },
        rows: [],
      };
      byDay.set(date, bucket);
    }
    bucket.rows.push(row);
    bucket.summary.total += 1;
    if (row.status === "ok") bucket.summary.ok += 1;
    else if (row.status === "degraded") bucket.summary.degraded += 1;
    else if (row.status === "error") bucket.summary.error += 1;
  }
  for (const bucket of byDay.values()) {
    bucket.summary.causes = topPublicCausesForDay(bucket.rows);
  }
  return [...byDay.values()].map((b) => b.summary).sort((a, b) => a.date.localeCompare(b.date));
}

export type StatusHistory = {
  current: { status: HealthStatus; checkedAt: Date } | null;
  days: DaySummary[];
  /** Earliest row in the whole table (not just the queried window) — grounds "monitoring since". */
  monitoringSince: Date | null;
  /**
   * 2026-09-29 監査4周目: 表を読めなかった（DB 不通など）。以前はここで投げていたため、
   * ISR（revalidate=300）の再生成が失敗し、**直前に生成した ok の頁**が出続けた。
   * 投げずに「読めない」を返し、頁が「読めない」と書けるようにする。
   */
  unreadable?: true;
};

/**
 * 最後の行からこれ以上空いたら、その行の status を「今」の status として言わない。
 * 平常時の書き手は自前の死活監視（毎時 0 分・30 分に /api/health を叩く）なので、行の間隔は
 * 最大でおよそ 30 分。15 分の余裕を足して 45 分。DB 不通のあいだ /api/health は 503 を返すが
 * 行は書けない——「最後の行が古い」ことが障害の唯一の痕跡になる。
 */
export const STATUS_STALE_AFTER_MS = 45 * 60 * 1000;

export type CurrentVerdict =
  | { kind: "fresh"; status: HealthStatus; checkedAt: Date; ageMs: number }
  | { kind: "stale"; lastStatus: HealthStatus; checkedAt: Date; ageMs: number }
  | { kind: "unreadable" }
  | { kind: "none" };

/** /status の「現在」を決める純関数。古い ok を ok と言わない。 */
export function currentVerdict(history: StatusHistory, now: Date): CurrentVerdict {
  if (history.unreadable) return { kind: "unreadable" };
  if (!history.current) return { kind: "none" };
  const ageMs = Math.max(0, now.getTime() - history.current.checkedAt.getTime());
  if (ageMs > STATUS_STALE_AFTER_MS) {
    return { kind: "stale", lastStatus: history.current.status, checkedAt: history.current.checkedAt, ageMs };
  }
  return { kind: "fresh", status: history.current.status, checkedAt: history.current.checkedAt, ageMs };
}

export type StatusHistoryShell = Pick<StatusHistory, "current" | "monitoringSince" | "unreadable">;
export type StatusHistoryDays = Pick<StatusHistory, "days" | "unreadable">;

function unreadableHistoryShell(): StatusHistoryShell {
  return { current: null, monitoringSince: null, unreadable: true };
}

function unreadableHistoryDays(): StatusHistoryDays {
  return { days: [], unreadable: true };
}

/** Newest and oldest rows only. /status TTFB uses this before the 30-day table streams. */
export async function getStatusHistoryShell(windowDays = 30): Promise<StatusHistoryShell> {
  void windowDays;
  const db = getDb();
  if (!db) return { current: null, monitoringSince: null };
  try {
    const [newest, oldest] = await Promise.all([
      db
        .select({ checkedAt: healthSnapshots.checkedAt, status: healthSnapshots.status })
        .from(healthSnapshots)
        .orderBy(desc(healthSnapshots.checkedAt))
        .limit(1),
      db
        .select({ checkedAt: healthSnapshots.checkedAt })
        .from(healthSnapshots)
        .orderBy(asc(healthSnapshots.checkedAt))
        .limit(1),
    ]);
    const current = newest[0] ? { status: newest[0].status as HealthStatus, checkedAt: newest[0].checkedAt } : null;
    const monitoringSince = oldest[0]?.checkedAt ?? null;
    return { current, monitoringSince };
  } catch (error) {
    if (isMissingSchemaError(error)) return { current: null, monitoringSince: null };
    logServerErrorSafe("status.history_shell_unreadable", error);
    return unreadableHistoryShell();
  }
}

/** Rows inside the window, bucketed by UTC day. Streamed after the shell on /status. */
export async function getStatusHistoryDays(windowDays = 30): Promise<StatusHistoryDays> {
  const db = getDb();
  if (!db) return { days: [] };
  try {
    const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    const inWindow = await db
      .select({
        checkedAt: healthSnapshots.checkedAt,
        status: healthSnapshots.status,
        detail: healthSnapshots.detail,
      })
      .from(healthSnapshots)
      .where(gte(healthSnapshots.checkedAt, cutoff));
    return { days: summarizeByDay(inWindow) };
  } catch (error) {
    if (isMissingSchemaError(error)) return { days: [] };
    logServerErrorSafe("status.history_days_unreadable", error);
    return unreadableHistoryDays();
  }
}

export async function getStatusHistory(windowDays = 30): Promise<StatusHistory> {
  const [shell, dayPart] = await Promise.all([getStatusHistoryShell(windowDays), getStatusHistoryDays(windowDays)]);
  if (shell.unreadable || dayPart.unreadable) {
    return { current: null, days: [], monitoringSince: null, unreadable: true };
  }
  return {
    current: shell.current,
    monitoringSince: shell.monitoringSince,
    days: dayPart.days,
  };
}
