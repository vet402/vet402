// ============================================================
// 鍵なしの呼び出しのうち client が browser のものについて、呼んだ頁のホスト名を日次で数える（2026-12-07 Takeshi 承認
// 「記録する」）。どのサイトに埋め込まれて /check などが呼ばれているかを知り、そのサイトの運営者を鍵・有料の候補にするため。
//
// 保存するのは client_referer_daily の (UTC 日, ルート名, ホスト名, 件数) だけ。ホスト名は Origin ヘッダ（"null" 以外）、
// 無ければ Referer ヘッダの URL から hostname だけを取る。パス・クエリ・ポート・URL 全体・UA・IP は保存しない。
// IP アドレスのホスト・読めない値・2048 文字超は "(none)"。1 日のホスト名の種類は MAX_REFERER_HOSTS_PER_DAY で止め、
// 超えた分は "(other)" に寄せる（Origin を偽って行を無制限に増やせないように）。
// 呼ぶのは recordClientUsage（枠を消費して 200 を返す鍵なしの呼び出し）からだけで、書き込みは枠の内側に収まる。
// ============================================================
import net from "node:net";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import type { ClientUsageRoute } from "@/lib/api/client-usage";

export const MAX_REFERER_HOSTS_PER_DAY = 200;
export const REFERER_NONE = "(none)";
export const REFERER_OTHER = "(other)";

function hostOf(raw: string | null): string | null {
  const v = (raw ?? "").trim();
  if (!v || v.toLowerCase() === "null") return null;
  if (v.length > 2048) return REFERER_NONE;
  try {
    let hostname = new URL(v).hostname.toLowerCase();
    if (hostname.startsWith("[") && hostname.endsWith("]")) hostname = hostname.slice(1, -1);
    if (!hostname) return REFERER_NONE;
    if (net.isIP(hostname) !== 0) return REFERER_NONE;
    if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
    if (hostname.length > 253 || !/^[a-z0-9.-]+$/.test(hostname)) return REFERER_NONE;
    return hostname;
  } catch {
    return REFERER_NONE;
  }
}

/** 呼んだ頁のホスト名。Origin を先に、無ければ Referer。どちらも無ければ "(none)"。 */
export function pageHost(headers: Pick<Headers, "get">): string {
  return hostOf(headers.get("origin")) ?? hostOf(headers.get("referer")) ?? REFERER_NONE;
}

/** 1 件を加算する単文 upsert。表が無ければ黙って抜け、ほかの失敗はログへ出して捨てる。 */
export async function upsertClientReferer(route: ClientUsageRoute, host: string, now: Date = new Date()): Promise<void> {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb();
  } catch (error) {
    logAndSwallowSafe("client_referer.record")(error);
    return;
  }
  if (!db) return;
  const day = now.toISOString().slice(0, 10);
  try {
    await db.execute(
      sql`INSERT INTO client_referer_daily (day, route, referer_host, count)
          SELECT ${day}::date, ${route}::text,
                 CASE WHEN EXISTS (SELECT 1 FROM client_referer_daily WHERE day = ${day}::date AND referer_host = ${host}::text)
                        OR ${host}::text IN (${REFERER_NONE}::text, ${REFERER_OTHER}::text)
                        OR (SELECT count(DISTINCT referer_host) FROM client_referer_daily WHERE day = ${day}::date) < ${MAX_REFERER_HOSTS_PER_DAY}::int
                      THEN ${host}::text ELSE ${REFERER_OTHER}::text END,
                 1::int
          ON CONFLICT (day, route, referer_host) DO UPDATE SET count = client_referer_daily.count + 1`,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("client_referer.record")(error);
  }
}
