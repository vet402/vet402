// ============================================================
// 鍵なしの日の上限（402／429・MCP の上限の結果）から、鍵の作成と同じ日の1回払いへ進んだ件数を数える（2026-12-13）。
//
// 1. 上限の本文の get_key_url を `${SIGNUP_URL}?ref=<token>` にする。token は
//    「版・出どころ・発行時刻（UTC 秒）・乱数」を HMAC で署名したもの。IP・ip_hash・UA は入れない。
//    鍵は API_KEY_PEPPER（本番で必須の既存の秘密）から HKDF で用途を分けて派生する。新しい env は作らない。
//    鍵が読めないときは ref を付けない（今の URL のまま）。
// 2. /signup（JS の道と Server Action の道。signup-core.ts）と、ログイン後の鍵の作成（POST /api/dashboard/keys）で
//    ref を受け取る。署名が正しく、発行から 7 日以内で、未使用なら client_usage_daily の
//    client keyless_limit_ref_key に 1 足す。使用済みの記録は既存の ip_rate_limits に乱数の桶（8 日で切れる）を置く。
//    数えるのは鍵の作成が成功した後で、応答の後（runAfterResponse）。失敗しても鍵の作成は変わらない。
// 3. 上限の後の 1 回払いが settle したとき、その日に同じ ip_hash が無料枠を使い切っていた（keyless_daily_usage の
//    count が上限に届いていた）なら client keyless_limit_paid_same_day に 1 足す。同じ呼び手の同じ日の 2 回目からは
//    数えない（その行の count を上限 + 1 にして印にする。枠の判定は count < 上限 なので変わらない）。
//    決済の結果・額・payTo・応答には触れない（応答の後・例外は捨てる）。
// 保存するのは client_usage_daily の (UTC 日, client, route, 件数) と、ip_rate_limits の乱数の桶だけ。
// ============================================================
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { SIGNUP_URL } from "@/lib/api/next-step";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import {
  KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT,
  KEYLESS_LIMIT_REF_KEY_CLIENT,
  upsertClientUsage,
  type ClientUsageRoute,
} from "@/lib/api/client-usage";
import { getClientIp } from "@/lib/api/client-ip";
import { keylessDailyIpHash } from "@/lib/api/keyless-callers";
import { utcDay } from "@/lib/api/keyless-week";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { sql } from "drizzle-orm";
import { KEYLESS_DAILY_CHECK_LIMIT } from "./config";
import { keylessDailyRowId } from "./usage";

/** 上限を返した口。r = GET /api/v1/decision、d = resources/{id}/decision、m = MCP の道具、
 *  c = GET /api/v1/check と /check?url= のページ（2026-12-14）。 */
export type LimitRefSource = "r" | "d" | "m" | "c";

const TOKEN_VERSION = "1";
/** 発行から数える期限。 */
export const LIMIT_REF_MAX_AGE_SEC = 7 * 86_400;
/** 発行時刻が今より先でも許す幅（時計のずれ）。 */
const FUTURE_SKEW_SEC = 300;
/** 使用済みの桶の窓。期限（7 日）より長く持つ。 */
export const USED_WINDOW_MS = 8 * 86_400_000;
const NONCE_BYTES = 12; // base64url 16 字
const SIG_BYTES = 16; // base64url 22 字
const TOKEN_RE = /^1([rdmc])\.(\d{1,12})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})$/;
/** 読む長さの上限。これより長い ref は形を見ずに捨てる。 */
const REF_MAX_CHARS = 128;

function refKey(): Buffer | null {
  const material = process.env.API_KEY_PEPPER?.trim();
  if (!material) return null;
  return Buffer.from(hkdfSync("sha256", material, "", "vet402/keyless-limit-ref/v1", 32));
}

function sign(key: Buffer, payload: string): string {
  return createHmac("sha256", key).update(payload).digest().subarray(0, SIG_BYTES).toString("base64url");
}

/** token を作る。鍵が無ければ null。 */
export function issueLimitRef(source: LimitRefSource, now: Date = new Date()): string | null {
  try {
    const key = refKey();
    if (!key) return null;
    const issued = Math.floor(now.getTime() / 1000);
    const nonce = randomBytes(NONCE_BYTES).toString("base64url");
    const payload = `${TOKEN_VERSION}${source}.${issued}.${nonce}`;
    return `${payload}.${sign(key, payload)}`;
  } catch {
    return null;
  }
}

/** 上限の本文の get_key_url。鍵が無ければ今と同じ SIGNUP_URL。 */
export function signupUrlWithLimitRef(source: LimitRefSource, now: Date = new Date()): string {
  const token = issueLimitRef(source, now);
  return token ? `${SIGNUP_URL}?ref=${token}` : SIGNUP_URL;
}

/** /signup の ?ref= から隠し欄へ渡す値。token の字と長さに合わないものは渡さない（中身の検証は数える時）。 */
export function signupLimitRefParam(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[0-9A-Za-z._-]{1,128}$/.test(raw) ? raw : undefined;
}

export type VerifiedLimitRef = { source: LimitRefSource; issuedAt: number; nonce: string };

/** 署名と期限だけを見る（使用済みかは見ない）。正しくなければ null。 */
export function verifyLimitRef(raw: unknown, now: Date = new Date()): VerifiedLimitRef | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > REF_MAX_CHARS) return null;
  const m = TOKEN_RE.exec(raw);
  if (!m) return null;
  const key = refKey();
  if (!key) return null;
  const [, source, issuedText, nonce, sig] = m;
  const expected = Buffer.from(sign(key, `${TOKEN_VERSION}${source}.${issuedText}.${nonce}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const issuedAt = Number(issuedText);
  const nowSec = Math.floor(now.getTime() / 1000);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > nowSec + FUTURE_SKEW_SEC) return null;
  if (nowSec - issuedAt > LIMIT_REF_MAX_AGE_SEC) return null;
  return { source: source as LimitRefSource, issuedAt, nonce };
}

/** 出どころを client_usage_daily の route へ。MCP は道具を分けず mcp:initialize（MCP の入口の意）に寄せる。 */
export function limitRefRoute(source: LimitRefSource): ClientUsageRoute {
  if (source === "d") return "decision";
  if (source === "m") return "mcp:initialize";
  if (source === "c") return "rest:check";
  return "rest:decision";
}

/**
 * 鍵の作成が成功した後に 1 回数える（返り値は数えたか）。署名・7 日・未使用のどれかが外れれば数えない。
 * 使用済みは ip_rate_limits の `keyless-limit-ref:<乱数>` の桶（上限 1・8 日）。例外は外へ出さない。
 */
export async function countLimitRefKeyCreated(raw: unknown, now: Date = new Date()): Promise<boolean> {
  try {
    const ref = verifyLimitRef(raw, now);
    if (!ref) return false;
    const used = await consumeIpRateLimit(`keyless-limit-ref:${ref.nonce}`, 1, USED_WINDOW_MS);
    if (!used.allowed) return false;
    await upsertClientUsage(KEYLESS_LIMIT_REF_KEY_CLIENT, limitRefRoute(ref.source), now);
    return true;
  } catch (error) {
    logAndSwallowSafe("keyless_limit_ref.count")(error);
    return false;
  }
}

/** 鍵の作成の後から呼ぶ入口。同期的に返り、例外を外へ出さない。ref が無ければ何もしない。 */
export function recordLimitRefKeyCreated(raw: unknown): void {
  try {
    if (typeof raw !== "string" || raw.trim() === "") return;
    const now = new Date();
    const ref = raw.trim();
    runAfterResponse(async () => {
      await countLimitRefKeyCreated(ref, now);
    });
  } catch (error) {
    logAndSwallowSafe("keyless_limit_ref.schedule")(error);
  }
}

/**
 * 同じ UTC 日にこの ip_hash が無料枠を使い切っていたら 1 回だけ数える（返り値は数えたか）。
 * 払える口は /api/v1/check と decision だけなので、見るのは check の枠の行。
 * keyless_daily_usage の count が上限ちょうどの行だけを上限 + 1 にし、行が返ったときだけ数える（同じ日の 2 回目は数えない）。
 */
export async function countPaidSameDayIfLimited(
  ip: string,
  route: ClientUsageRoute,
  now: Date = new Date(),
): Promise<boolean> {
  try {
    if (!ip || ip === "unknown") return false;
    const db = getDb();
    if (!db) return false;
    const ipHash = await keylessDailyIpHash(ip, now);
    if (!ipHash) return false;
    const day = utcDay(now);
    const marked = rowsOf<{ count: number }>(
      await db.execute(sql`
        UPDATE keyless_daily_usage SET count = ${KEYLESS_DAILY_CHECK_LIMIT + 1}
        WHERE ip_hash = ${keylessDailyRowId(ipHash, "check")} AND day = ${day}::date AND count = ${KEYLESS_DAILY_CHECK_LIMIT}
        RETURNING count
      `),
    );
    if (marked.length === 0) return false;
    await upsertClientUsage(KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT, route, now);
    return true;
  } catch (error) {
    logAndSwallowSafe("keyless_limit_paid_same_day.count")(error);
    return false;
  }
}

/**
 * 決済が settle した後に呼ぶ。同期的に返り、例外を外へ出さない。決済の応答には何も足さない。
 * IP は応答の後の処理の中でハッシュにするだけで、保存しない。
 */
export function recordPaidSameDayIfLimited(request: Request, route: ClientUsageRoute): void {
  try {
    const ip = getClientIp(request);
    const now = new Date();
    runAfterResponse(async () => {
      await countPaidSameDayIfLimited(ip, route, now);
    });
  } catch (error) {
    logAndSwallowSafe("keyless_limit_paid_same_day.schedule")(error);
  }
}
