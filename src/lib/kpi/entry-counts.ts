// ============================================================
// 入口ごとの日の合計（2026-12-30）。入口: entryStepsEnabled、countEntry、entryClient、recordEntryRefusal、recordRefusedResponse、recordEntryCall、recordFirstCallOfWeek。
//
// 置き場は site_events_daily（UTC 日・event・path・source・件数だけの表）。新しい表も列も要らない。
// 書くのはこのファイルの決まった語だけで、要求の URL・問い合わせ・IP・User-Agent・鍵・識別子は書かない。
// ブラウザの口（/api/v1/site-events）は SITE_EVENTS に無い event を断るので、ここの event は外から足せない。
//
// 旗 ENTRY_STEPS_ENABLED が "true" の時だけ書く。説明は /legal/privacy の Site usage counts（2026-12-31）。
// ============================================================
import { sql } from "drizzle-orm";
import { clientUsageLabel, isKeylessRequest, isOwnPageRequest } from "@/lib/api/client-usage";
import { getDb } from "@/lib/db/client";
import { readBodyCapped } from "@/lib/net/read-capped";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

export type EntryEvent = "mcp_step" | "entry_refused" | "entry_first_call" | "entry_call";

/** いちばん長い path（no_session_version/fail/<道具>/<理由の語>）が切れない長さ。 */
const MAX_CHARS = 96;
/** 断りの答えの写しを読む上限。 */
const REFUSAL_MAX_BYTES = 64 * 1024;
/** vet402 自身が書いた error の語の形。外れた物は other にする。 */
const WORD_RE = /^[a-z][a-z0-9_]{0,39}$/;

export function entryStepsEnabled(): boolean {
  return (process.env.ENTRY_STEPS_ENABLED ?? "").trim().toLowerCase() === "true";
}

/** 日の合計に 1 足す。呼ぶのは応答の後。 */
export async function countEntry(event: EntryEvent, path: string, source: string, now = new Date()): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.execute(
    sql`INSERT INTO site_events_daily (day, event, path, source, count)
        VALUES (${now.toISOString().slice(0, 10)}::date, ${event}, ${path.slice(0, MAX_CHARS)}, ${source.slice(0, MAX_CHARS)}, 1)
        ON CONFLICT (day, event, path, source) DO UPDATE SET count = site_events_daily.count + 1`,
  );
}

/** 決まった client の名前から版を落とす（版は呼び手が名乗るので、行が増える）。 */
export const withoutVersion = (label: string): string => label.split("/")[0]!;

/** REST の呼び手の名前。鍵を送った要求には +key を付ける（鍵が有効かは見ない）。 */
export function entryClient(headers: Headers): string {
  const name = withoutVersion(clientUsageLabel(headers.get("user-agent"), isOwnPageRequest(headers)));
  return isKeylessRequest(headers) ? name : `${name}+key`;
}

/** 400 と 404 を、口・呼び手の名前・理由の語だけで数える。body は vet402 の答えで、読むのは error の語だけ。 */
export function recordEntryRefusal(headers: Headers, entry: string, status: number, body: unknown): void {
  if ((status !== 400 && status !== 404) || !entryStepsEnabled()) return;
  const word = (body as { error?: unknown } | null)?.error;
  const reason = typeof word === "string" && WORD_RE.test(word) ? word : "other";
  const source = `${entryClient(headers)}/${status}/${reason}`;
  runAfterResponse(() => countEntry("entry_refused", entry, source).catch(logAndSwallowSafe("entry_counts.refused")));
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** 本文をまだ読んでいない答えの 400 と 404 を数える。返す答えには触らない（写しを、応答の後に読む）。 */
export function recordRefusedResponse(headers: Headers, entry: string, res: Response): void {
  if ((res.status !== 400 && res.status !== 404) || !entryStepsEnabled()) return;
  const copy = res.clone();
  runAfterResponse(async () => {
    const text = await readBodyCapped(copy, REFUSAL_MAX_BYTES).catch(() => "");
    recordEntryRefusal(headers, entry, copy.status, parsed(text));
  });
}

/** ほかの口と同じ名前で数えられている口を、分けて数える。 */
export function recordEntryCall(headers: Headers, entry: string): void {
  if (!entryStepsEnabled()) return;
  const client = entryClient(headers);
  runAfterResponse(() => countEntry("entry_call", entry, client).catch(logAndSwallowSafe("entry_counts.call")));
}

/** その週に初めて来た鍵なしの呼び手を、最初に使った口と名前で数える。誰かは残さない。 */
export async function recordFirstCallOfWeek(entry: string, client: string, cameLastWeek: boolean, now: Date): Promise<void> {
  await countEntry("entry_first_call", `${entry}/${cameLastWeek ? "returning" : "new"}`, client, now);
}
