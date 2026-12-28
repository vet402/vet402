// ============================================================
// 調べられた先の host ごとの日次の件数（host_lookup_daily・2026-12-14・特命A の発注）。
//
// 売り手に「あなたの host は今週 N 回調べられた」と書けるようにするため、答えを返した呼び出しだけを
// (UTC 日, host, 呼び手の種類) の 1 行に count を足す。
//
// 数える口（答えを返したときだけ・応答の後に書く）:
//   - GET /api/v1/check と GET /api/v1/decision（鍵なし・鍵あり。HTTP 200 のときだけ。keyless-check-route.ts）
//   - /check?url= の頁（サーバーで判定を読めたときだけ。読めずにブラウザが /api/v1/check を呼んだ分はそちらで数える）
//   - GET /api/v1/resources/{id}/decision（判定を返したときだけ。host は掲載の canonical_url から）
//   - MCP の check_x402_seller・check_my_x402_endpoint・safe_pay_plan・get_purchase_receipts（url を渡して result が
//     isError でないときだけ）
//
// host は censusHostSql と同じ規則（normalizeResourceKey → 最初の `/` の前・末尾の `:ポート` を落とす・小文字）。
// 呼び手の種類（caller_kind）は決まった 7 語だけ:
//   self-monitor … 自社の監視（clientUsageLabel・mcpClientUsageLabel の判定）。外して数えられるよう分けて残す
//   keyed        … 有効な API 鍵で呼んだもの（REST だけ。鍵の id は残さない）
//   mcp          … MCP の道具（鍵の有無は見ない）
//   crawler・site・browser … clientUsageLabel の同じ名前
//   other        … それ以外（UA 無し・curl・配布物の SDK など）
//
// 残さないもの: IP・その hash・URL のパス・クエリ・鍵 id・user_id・UA の生の文字列。
// 記録の失敗で応答を変えない・遅らせない（書き込みは runAfterResponse。例外は握る）。応答・402・課金・上限の数え方は変えない。
// 表が無い間（本番に SQL を流す前）の書き込みは黙って捨てる。
// SQL: scripts/sql/2026-12-14-host-lookup-daily.sql
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { censusHostOfResourceKey } from "@/lib/observatory/census-host";
import {
  BROWSER_CLIENT,
  CRAWLER_CLIENT,
  SELF_MONITOR_CLIENT,
  SITE_CLIENT,
  clientUsageLabel,
  isOwnPageRequest,
  mcpClientUsageLabel,
} from "@/lib/api/client-usage";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

export const HOST_LOOKUP_CALLER_KINDS = [
  SELF_MONITOR_CLIENT,
  "keyed",
  "mcp",
  CRAWLER_CLIENT,
  SITE_CLIENT,
  BROWSER_CLIENT,
  "other",
] as const;
export type HostLookupCallerKind = (typeof HOST_LOOKUP_CALLER_KINDS)[number];

/** 数える MCP の道具（url を受け取って売り手の記録を読む道具）。名前は src/lib/mcp/tools.ts の TOOL_NAMES と同じ（試験が突き合わせる）。 */
export const HOST_LOOKUP_MCP_TOOLS: readonly string[] = [
  "check_x402_seller",
  "check_my_x402_endpoint",
  "safe_pay_plan",
  "get_purchase_receipts",
];

/** DNS の名前の上限。これより長い host は書かない。 */
const MAX_HOST_CHARS = 253;
const URL_READ_CHARS = 4096;

/**
 * 調べられた URL から host を切り出す（censusHostSql と同じ規則）。http(s) の URL として読めないもの・host が空のものは null。
 * パス・クエリ・userinfo は返さない。https:// の無い入力は、答えと同じ host に数える。
 */
export function hostLookupHostOf(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = completeHttpsUrl(rawUrl).trim();
  if (trimmed === "" || trimmed.length > URL_READ_CHARS) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.hostname === "") return null;
  const host = censusHostOfResourceKey(normalizeResourceKey(trimmed));
  if (host === "" || host.length > MAX_HOST_CHARS) return null;
  return host;
}

/** REST と /check の頁の呼び手の種類。self-monitor → keyed → clientUsageLabel の crawler・site・browser → other の順。 */
export function restHostLookupCallerKind(headers: Pick<Headers, "get">, keyed: boolean): HostLookupCallerKind {
  const label = clientUsageLabel(headers.get("user-agent"), isOwnPageRequest(headers));
  if (label === SELF_MONITOR_CLIENT) return SELF_MONITOR_CLIENT;
  if (keyed) return "keyed";
  if (label === CRAWLER_CLIENT || label === SITE_CLIENT || label === BROWSER_CLIENT) return label;
  return "other";
}

/** MCP の道具の呼び手の種類。自社の監視だけ self-monitor、それ以外は mcp。 */
export function mcpHostLookupCallerKind(headers: Pick<Headers, "get">): HostLookupCallerKind {
  return mcpClientUsageLabel(headers.get("user-agent")) === SELF_MONITOR_CLIENT ? SELF_MONITOR_CLIENT : "mcp";
}

/** 1 件を加算する単文 upsert。失敗は捨てる（表が無いときは黙って、それ以外はログへ）。 */
export async function upsertHostLookup(host: string, kind: HostLookupCallerKind, now: Date = new Date()): Promise<void> {
  try {
    const db = getDb();
    if (!db) return;
    const day = now.toISOString().slice(0, 10);
    await db.execute(
      sql`INSERT INTO host_lookup_daily (day, host, caller_kind, count)
          VALUES (${day}::date, ${host}::text, ${kind}::text, 1)
          ON CONFLICT (day, host, caller_kind) DO UPDATE SET count = host_lookup_daily.count + 1`,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return;
    logAndSwallowSafe("host_lookup.record")(error);
  }
}

/** 応答の後に 1 件を足す。同期的に返り、例外を外へ出さない。 */
export function recordHostLookup(rawUrl: string | null | undefined, kind: HostLookupCallerKind): void {
  try {
    const host = hostLookupHostOf(rawUrl);
    if (!host) return;
    const now = new Date();
    runAfterResponse(() => upsertHostLookup(host, kind, now));
  } catch (error) {
    logAndSwallowSafe("host_lookup.schedule")(error);
  }
}

/** REST（/api/v1/check・/api/v1/decision・resources/{id}/decision）と /check の頁から呼ぶ入口。 */
export function recordRestHostLookup(headers: Pick<Headers, "get">, rawUrl: string | null | undefined, keyed: boolean): void {
  try {
    recordHostLookup(rawUrl, restHostLookupCallerKind(headers, keyed));
  } catch (error) {
    logAndSwallowSafe("host_lookup.schedule")(error);
  }
}

/**
 * GET /api/v1/check と GET /api/v1/decision（keyless-check-route.ts）から、返す応答が決まった後に呼ぶ。HTTP 200 で、
 * route が rest:check か rest:decision のときだけ、`?url=` の host を 1 件足す（presign は数えない）。
 */
export function recordCheckRouteHostLookup(request: Request, usageRoute: string, status: number, keyed: boolean): void {
  try {
    if (status !== 200 || (usageRoute !== "rest:check" && usageRoute !== "rest:decision")) return;
    recordRestHostLookup(request.headers, new URL(request.url).searchParams.get("url"), keyed);
  } catch (error) {
    logAndSwallowSafe("host_lookup.schedule")(error);
  }
}

type RpcLike ={ method?: unknown; params?: { name?: unknown; arguments?: unknown } };

/** 応答の本文（JSON か SSE の data 行）に、isError でない JSON-RPC の result があるか。 */
function hasOkToolResult(contentType: string, text: string): boolean {
  const bodies = contentType.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
    : [text];
  for (const b of bodies) {
    try {
      const v = JSON.parse(b) as { result?: { isError?: unknown } };
      if (v && typeof v === "object" && v.result && typeof v.result === "object" && v.result.isError !== true) return true;
    } catch {
      // 読めない行は数えない
    }
  }
  return false;
}

/**
 * MCP の入口（src/app/api/mcp/route.ts）から、HTTP 200 の応答のあとに呼ぶ。数える道具に url を渡して、
 * result が isError でないときだけ 1 件足す。同期的に返り、例外を外へ出さない。
 */
export function recordMcpHostLookup(headers: Pick<Headers, "get">, rpc: unknown, contentType: string, body: string): void {
  try {
    if (!rpc || typeof rpc !== "object" || Array.isArray(rpc)) return;
    const r = rpc as RpcLike;
    if (r.method !== "tools/call" || typeof r.params?.name !== "string") return;
    if (!HOST_LOOKUP_MCP_TOOLS.includes(r.params.name)) return;
    const args = r.params.arguments;
    const url = args && typeof args === "object" ? (args as { url?: unknown }).url : undefined;
    if (typeof url !== "string") return;
    if (!hasOkToolResult(contentType, body)) return;
    recordHostLookup(url, mcpHostLookupCallerKind(headers));
  } catch (error) {
    logAndSwallowSafe("host_lookup.schedule")(error);
  }
}
