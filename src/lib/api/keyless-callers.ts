// ============================================================
// KeylessUsageRoute、isCountableCaller、callerHashHex、bloomBits、recordKeylessCallerVisit、keylessDailyIpHash、scheduleKeylessCallerRecord、readKeylessCallerStats を export する。
// 入口: KeylessUsageRoute、isCountableCaller、callerHashHex、bloomBits、recordKeylessCallerVisit、keylessDailyIpHash、scheduleKeylessCallerRecord、readKeylessCallerStats。
// ============================================================
import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { getClientIp } from "@/lib/api/client-ip";
import { CRAWLER_CLIENT, SITE_CLIENT, clientUsageLabel, isOwnPageRequest } from "@/lib/api/client-usage";
import { isExcludedPublicClient } from "@/lib/api/client-usage-public-aggregate";
import { addUtcWeeks, utcDay, utcWeekStart } from "@/lib/api/keyless-week";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import { entryClient, entryStepsEnabled, recordFirstCallOfWeek } from "@/lib/kpi/entry-counts";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { recordKeylessDecisionCaller } from "@/lib/api/weekly-pro-meter";
import { SaltMemo } from "@/lib/api/salt-memo";

const BLOOM_M = 1 << 20;
const BLOOM_K = 4;

export type KeylessUsageRoute = "rest:check" | "rest:decision";

/**
 * 呼び手として数えてよい呼び出しか（WO-1・2026-11-29）。vet402 自身の監視・観測所・自サイト・crawler は数えない。
 * 件数（publicApiUsage）と同じ除外の規則を使う。UA の生の値は返さない。
 */
export function isCountableCaller(headers: Pick<Headers, "get">): boolean {
  const label = clientUsageLabel(headers.get("user-agent"), isOwnPageRequest(headers));
  if (isExcludedPublicClient(label)) return false;
  return label !== SITE_CLIENT && label !== CRAWLER_CLIENT;
}

function saltBytesFromHex(hex: string): Buffer {
  return Buffer.from(hex, "hex");
}

function callerDigest(saltHex: string, ip: string, userAgent: string): Buffer {
  return createHash("sha256")
    .update(saltBytesFromHex(saltHex))
    .update(ip)
    .update("\n")
    .update(userAgent)
    .digest();
}

export function callerHashHex(saltHex: string, ip: string, userAgent: string): string {
  return callerDigest(saltHex, ip, userAgent).toString("hex");
}

export function bloomBits(digest: Buffer): number[] {
  const bits: number[] = [];
  for (let i = 0; i < BLOOM_K; i++) {
    bits.push(digest.readUInt32BE((i * 4) % 28) % BLOOM_M);
  }
  return bits;
}

/**
 * 週の salt をプロセスの中で覚える（2026-12-22 費用の第2段 P3）。salt の行は週ごとに 1 回だけ作られ（ON CONFLICT DO NOTHING）、
 * その週の中では変わらない（消すのは週が閉じた後の closeCompletedKeylessWeeks だけ）。覚えるのは DB から読んだ値だけ。
 * 鍵は db ごと（試験の偽の DB を取り違えない）・週ごと。1 回の記録に要るのは今の週と次の週だけなので、その 2 週までしか持たず、
 * 記録のたびに今の週より前の鍵を捨てる（公開のプライバシーの説明「前の週の salt を持たない」に合わせる。2026-12-22 点検の指摘）。
 */
const WEEK_SALT_MEMO_MAX = 2;
let weekSaltMemo = new SaltMemo(WEEK_SALT_MEMO_MAX);

/** 試験用: 表を消した後に、覚えた週の salt を捨てる。 */
export function __clearKeylessWeekSaltMemoForTests(): void {
  weekSaltMemo = new SaltMemo(WEEK_SALT_MEMO_MAX);
}

/** 試験用: その db について、いま覚えている週の鍵。 */
export function __keylessWeekSaltMemoKeysForTests(db: object): string[] {
  return weekSaltMemo.keys(db);
}

async function ensureWeekSalt(db: NonNullable<ReturnType<typeof getDb>>, weekStart: string): Promise<string | null> {
  const hit = weekSaltMemo.get(db, weekStart);
  if (hit) return hit;
  const salt = await ensureWeekSaltFromDb(db, weekStart);
  if (salt) weekSaltMemo.set(db, weekStart, salt);
  return salt;
}

async function ensureWeekSaltFromDb(db: NonNullable<ReturnType<typeof getDb>>, weekStart: string): Promise<string | null> {
  const rows = rowsOf<{ salt: string }>(
    await db.execute(sql`SELECT salt FROM keyless_week_salts WHERE week_start = ${weekStart}::date`),
  );
  const hit = rows[0]?.salt;
  if (hit) return hit;
  const salt = randomBytes(32).toString("hex");
  await db.execute(
    sql`INSERT INTO keyless_week_salts (week_start, salt)
        VALUES (${weekStart}::date, ${salt}::text)
        ON CONFLICT (week_start) DO NOTHING`,
  );
  const again = rowsOf<{ salt: string }>(
    await db.execute(sql`SELECT salt FROM keyless_week_salts WHERE week_start = ${weekStart}::date`),
  );
  return again[0]?.salt ?? null;
}

async function carryBitsPresent(db: NonNullable<ReturnType<typeof getDb>>, weekStart: string, bits: number[]): Promise<boolean> {
  if (bits.length === 0) return false;
  const needed = [...new Set(bits)];
  const rows = rowsOf<{ bit: number }>(
    await db.execute(
      sql`SELECT bit FROM keyless_carry_bits
          WHERE week_start = ${weekStart}::date
            AND bit IN (${sql.join(needed.map((b) => sql`${b}::int`), sql`, `)})`,
    ),
  );
  const have = new Set(rows.map((r) => r.bit));
  return needed.every((b) => have.has(b));
}

async function insertCarryBits(
  db: NonNullable<ReturnType<typeof getDb>>,
  weekStart: string,
  bits: number[],
): Promise<void> {
  // 2026-12-22 費用の第2段 P3: 1 bit 1 文だった INSERT を 1 文にまとめる（同じ行が入る・重複は ON CONFLICT DO NOTHING）。
  const unique = [...new Set(bits)];
  if (unique.length === 0) return;
  await db.execute(
    sql`INSERT INTO keyless_carry_bits (week_start, bit)
        VALUES ${sql.join(
          unique.map((bit) => sql`(${weekStart}::date, ${bit}::int)`),
          sql`, `,
        )}
        ON CONFLICT DO NOTHING`,
  );
}

async function upsertCallerDay(
  db: NonNullable<ReturnType<typeof getDb>>,
  weekStart: string,
  callerHash: string,
  day: string,
  isReturning: boolean,
): Promise<void> {
  // WO-1（2026-11-29）: 呼び手ごとの回数（calls）も数える。上位1の占有率に使う。
  // scripts/sql/2026-11-30-keyless-caller-calls.sql を当てる前の DB では calls 列が無いので、従来の書き方に戻す。
  try {
    await db.execute(
      sql`INSERT INTO keyless_caller_days (week_start, caller_hash, day, is_returning, calls)
          VALUES (${weekStart}::date, ${callerHash}::text, ${day}::date, ${isReturning}::boolean, 1)
          ON CONFLICT (week_start, caller_hash, day)
          DO UPDATE SET is_returning = keyless_caller_days.is_returning OR EXCLUDED.is_returning,
                        calls = keyless_caller_days.calls + 1`,
    );
    return;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }
  await db.execute(
    sql`INSERT INTO keyless_caller_days (week_start, caller_hash, day, is_returning)
        VALUES (${weekStart}::date, ${callerHash}::text, ${day}::date, ${isReturning}::boolean)
        ON CONFLICT (week_start, caller_hash, day)
        DO UPDATE SET is_returning = keyless_caller_days.is_returning OR EXCLUDED.is_returning`,
  );
}

/** 今週の行がまだ無いか。同じ呼び手の最初の 2 回が同時に来ると、2 と数えることがある。 */
async function isNewThisWeek(db: NonNullable<ReturnType<typeof getDb>>, weekStart: string, callerHash: string): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`SELECT 1 FROM keyless_caller_days WHERE week_start = ${weekStart}::date AND caller_hash = ${callerHash}::text LIMIT 1`),
  );
  return rows.length === 0;
}

export async function recordKeylessCallerVisit(
  ip: string,
  userAgent: string,
  now: Date = new Date(),
  first?: { entry: string; client: string },
): Promise<void> {
  const db = getDb();
  if (!db) return;
  try {
    const weekStart = utcWeekStart(now);
    const day = utcDay(now);
    const nextWeek = addUtcWeeks(weekStart, 1);
    weekSaltMemo.dropBefore(db, weekStart);
    const saltNow = await ensureWeekSalt(db, weekStart);
    const saltNext = await ensureWeekSalt(db, nextWeek);
    if (!saltNow || !saltNext) return;

    const digestNow = callerDigest(saltNow, ip, userAgent);
    const callerHash = digestNow.toString("hex");
    const bitsNow = bloomBits(digestNow);
    const isReturning = await carryBitsPresent(db, weekStart, bitsNow);

    const digestNext = callerDigest(saltNext, ip, userAgent);
    const bitsNext = bloomBits(digestNext);
    await insertCarryBits(db, nextWeek, bitsNext);
    const firstOfWeek = first !== undefined && (await isNewThisWeek(db, weekStart, callerHash));
    await upsertCallerDay(db, weekStart, callerHash, day, isReturning);
    if (first && firstOfWeek) await recordFirstCallOfWeek(first.entry, first.client, isReturning, now);
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    throw error;
  }
}

/** UTC-day bucket: salted IP hash (empty UA — per-IP, not per-UA). Same digest as weekly caller metrics. */
export async function keylessDailyIpHash(ip: string, at = new Date()): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  try {
    // 鍵なしの日次の回数制限（keyless-daily）の鍵。2026-12-22 P3 の salt の覚え置きは記録の側だけに使い、回数制限の読みは今どおり。
    const salt = await ensureWeekSaltFromDb(db, utcWeekStart(at));
    if (!salt) return null;
    return callerHashHex(salt, ip, "");
  } catch {
    return null;
  }
}

/** Schedule a keyless check/decision visit count (no IP/UA stored). 旗が入の時は「週の最初の口」も日の合計に足す。
 * entry を渡さないのは /mcp と resources/{id}/decision の 2 つで、MCP の客が必ず送る Accept で分ける。 */
export function scheduleKeylessCallerRecord(headers: Headers, entry?: string): void {
  try {
    if (!isCountableCaller(headers)) return;
    const ip = getClientIp(new Request("https://vet402.com/", { headers })) ?? "unknown";
    const ua = (headers.get("user-agent") ?? "").slice(0, 512);
    const first = entryStepsEnabled() ? { entry: entry ?? (headers.get("accept")?.includes("text/event-stream") ? "mcp" : "decision"), client: entryClient(headers) } : undefined;
    runAfterResponse(() =>
      Promise.all([
        recordKeylessCallerVisit(ip, ua, undefined, first),
        // 日ごとの分布。unknown は1人にまとまって上限の当たり方を偽るので数えない。IP は渡してハッシュし、保存しない。
        ip === "unknown" ? Promise.resolve() : recordKeylessDecisionCaller(ip),
      ]).catch(logAndSwallowSafe("keyless_callers.record")),
    );
  } catch (error) {
    logAndSwallowSafe("keyless_callers.schedule")(error);
  }
}

type KeylessCallerWeek = {
  week_start: string;
  keyless_callers_7d: number;
  keyless_callers_2plus_days_7d: number;
  keyless_callers_returning_wow: number;
  in_progress?: true;
};

export async function readKeylessCallerStats(): Promise<{ weeks: KeylessCallerWeek[] }> {
  const db = getDb();
  if (!db) return { weeks: [] };
  const currentWeek = utcWeekStart();

  let closed: {
    week_start: string;
    callers: number;
    callers_2plus_days: number;
    returning_wow: number;
  }[] = [];
  try {
    closed = rowsOf<{
      week_start: string;
      callers: number;
      callers_2plus_days: number;
      returning_wow: number;
    }>(
      await db.execute(
        sql`SELECT week_start::text,
                   callers::int,
                   callers_2plus_days::int,
                   returning_wow::int
            FROM keyless_caller_weekly
            ORDER BY week_start DESC
            LIMIT 52`,
      ),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  let live: {
    callers: number;
    callers_2plus_days: number;
    returning_wow: number;
  } | null = null;
  try {
    live =
      rowsOf<{
        callers: number;
        callers_2plus_days: number;
        returning_wow: number;
      }>(
        await db.execute(sql`
          SELECT (SELECT count(DISTINCT caller_hash)::int FROM keyless_caller_days WHERE week_start = ${currentWeek}::date) AS callers,
                 (SELECT count(*)::int FROM (
                    SELECT caller_hash FROM keyless_caller_days
                    WHERE week_start = ${currentWeek}::date
                    GROUP BY caller_hash HAVING count(DISTINCT day) >= 2
                  ) s) AS callers_2plus_days,
                 (SELECT count(DISTINCT caller_hash)::int FROM keyless_caller_days
                  WHERE week_start = ${currentWeek}::date AND is_returning = true) AS returning_wow
        `),
      )[0] ?? null;
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  const weeks: KeylessCallerWeek[] = closed.map((row) => ({
    week_start: row.week_start,
    keyless_callers_7d: row.callers,
    keyless_callers_2plus_days_7d: row.callers_2plus_days,
    keyless_callers_returning_wow: row.returning_wow,
  }));

  let pendingClosed: {
    week_start: string;
    callers: number;
    callers_2plus_days: number;
    returning_wow: number;
  }[] = [];
  try {
    pendingClosed = rowsOf<{
      week_start: string;
      callers: number;
      callers_2plus_days: number;
      returning_wow: number;
    }>(
      await db.execute(sql`
        WITH pending AS (
          SELECT DISTINCT week_start FROM keyless_caller_days
          WHERE week_start < ${currentWeek}::date
            AND NOT EXISTS (
              SELECT 1 FROM keyless_caller_weekly w WHERE w.week_start = keyless_caller_days.week_start
            )
        )
        SELECT p.week_start::text,
               (SELECT count(DISTINCT caller_hash)::int FROM keyless_caller_days d
                WHERE d.week_start = p.week_start) AS callers,
               (SELECT count(*)::int FROM (
                  SELECT caller_hash FROM keyless_caller_days d
                  WHERE d.week_start = p.week_start
                  GROUP BY caller_hash HAVING count(DISTINCT day) >= 2
                ) s) AS callers_2plus_days,
               (SELECT count(DISTINCT caller_hash)::int FROM keyless_caller_days d
                WHERE d.week_start = p.week_start AND d.is_returning = true) AS returning_wow
        FROM pending p
        ORDER BY p.week_start DESC
      `),
    );
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }

  const byWeek = new Map(weeks.map((w) => [w.week_start, w]));
  for (const row of pendingClosed) {
    if (!byWeek.has(row.week_start)) {
      byWeek.set(row.week_start, {
        week_start: row.week_start,
        keyless_callers_7d: row.callers,
        keyless_callers_2plus_days_7d: row.callers_2plus_days,
        keyless_callers_returning_wow: row.returning_wow,
      });
    }
  }

  const merged = [...byWeek.values()].sort((a, b) => b.week_start.localeCompare(a.week_start));

  if (live) {
    const current = byWeek.get(currentWeek);
    if (current) {
      current.keyless_callers_7d = live.callers;
      current.keyless_callers_2plus_days_7d = live.callers_2plus_days;
      current.keyless_callers_returning_wow = live.returning_wow;
      current.in_progress = true;
    } else {
      merged.unshift({
        week_start: currentWeek,
        keyless_callers_7d: live.callers,
        keyless_callers_2plus_days_7d: live.callers_2plus_days,
        keyless_callers_returning_wow: live.returning_wow,
        in_progress: true as const,
      });
    }
  }

  return { weeks: merged };
}