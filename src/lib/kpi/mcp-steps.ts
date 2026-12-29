// ============================================================
// MCP の「つながる → 道具一覧 → 答え」を数える（2026-12-30）。入口: issueMcpSessionId、recordMcpStep。
//
// 版で置き場が分かれる:
//   2025-11-25 まで … initialize の答えに乱数の Mcp-Session-Id を付ける。客が付けて返せば、接続ごとに funnel_events へ 1 行ずつ。
//   2026-07-28 から … 仕様が接続の印と initialize を無くした（印を出さない・返さない）。日の合計（entry-counts.ts）だけ。
//                     Claude Code 2.1.358 はこちら（server/discover → tools/list。2026-12-30 に実物で確認）。
// サーバーは印を覚えない。知らない印・古い印・印なしでも答えは同じで、404 にしない。だから実体がいくつあっても同じに動く。
//
// 巡回と社内の確認（UA か clientInfo が kizuna- で始まるか、client-usage.ts の SELF_MONITOR_NAMES にある名前）には印を出さない。行を増やさず、数からも外れる。
//
// funnel_events の tool_name（道具の名前だけの今までの行とは、/ があるかで分かれる）:
//   open/<client>（/mcp/pay は open.pay/<client>。鍵を送った接続は末尾に +key）
//   list/ok ・ ok/<道具> ・ fail/<道具か list>/<理由の語>
// 毎分の枠で断った要求だけは、印があっても日の合計（mcp_step の session/fail/<道具か list>/minute_limit）。
// 旗: MCP_SESSION_ID_ENABLED=false で発行を止める。段の記録は ENTRY_STEPS_ENABLED=true の時だけ。
// ============================================================
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { CRAWLER_CLIENT, SELF_MONITOR_CLIENT, isKeylessRequest, mcpInitializeUsageLabel } from "@/lib/api/client-usage";
import { getDb } from "@/lib/db/client";
import { countEntry, entryStepsEnabled, withoutVersion } from "@/lib/kpi/entry-counts";
import { funnelCallerHash, utcDay } from "@/lib/kpi/funnel-events";
import { GATEWAY_PAY_PLAN_TOOL } from "@/lib/mcp/gateway-pay-plan";
import { ERROR_TEXT } from "@/lib/mcp/text";
import { TOOL_NAMES } from "@/lib/mcp/tools";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

export const MCP_SESSION_HEADER = "Mcp-Session-Id";
/** この版から、仕様に接続の印が無い。 */
const NO_SESSION_SINCE = "2026-07-28";
const TOOLS: ReadonlySet<string> = new Set([...Object.values(TOOL_NAMES), GATEWAY_PAY_PLAN_TOOL]);
const RPC_CODES: ReadonlySet<number> = new Set([-32700, -32600, -32601, -32602, -32603, -32020]);

type Rpc = { method?: unknown; params?: unknown } | null;
/** 答えの本文か、本文を作る前に止めた理由。 */
export type McpStepResult = { contentType: string; body: string } | { stopped: "minute_limit" | "daily_limit" | "unavailable" };

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});

function isNoSessionVersion(request: Request): boolean {
  const v = request.headers.get("mcp-protocol-version")?.trim() ?? "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= NO_SESSION_SINCE;
}

/** 決まった名前だけを返す。clientInfo は initialize では params、2026-07-28 からは毎回 _meta にある。 */
function clientOf(request: Request, rpc: Rpc): string {
  const params = obj(rpc?.params);
  const info = obj(params.clientInfo ?? obj(params._meta)["io.modelcontextprotocol/clientInfo"]);
  const name = typeof info.name === "string" ? info.name.slice(0, 200) : "";
  const version = typeof info.version === "string" ? info.version.slice(0, 40) : "";
  return withoutVersion(mcpInitializeUsageLabel(name ? `${name}/${version}` : null, request.headers.get("user-agent")));
}

function resultsIn(contentType: string, body: string): Record<string, unknown>[] {
  const texts = contentType.includes("text/event-stream")
    ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5))
    : [body];
  return texts.flatMap((t) => {
    try {
      return [obj(JSON.parse(t))];
    } catch {
      return [];
    }
  });
}

/** 答えなら null、失敗なら理由の語。語は決まった一覧からだけ選び、本文の文は返さない。 */
export function mcpFailure(result: McpStepResult): string | null {
  if ("stopped" in result) return result.stopped;
  const messages = resultsIn(result.contentType, result.body);
  const answer = messages.find((m) => "result" in m);
  if (!answer) {
    const code = obj(messages.find((m) => "error" in m)?.error).code;
    return typeof code === "number" && RPC_CODES.has(code) ? `rpc${code}` : "rpc_other";
  }
  const out = obj(answer.result);
  if (out.isError !== true) return null;
  const text = obj((Array.isArray(out.content) ? out.content : [])[0]).text;
  if (typeof text !== "string") return "tool_error";
  if (text.startsWith("Input validation error")) return "invalid_input";
  const word = resultsIn("application/json", text)[0]?.error;
  if (word === "temporarily_unavailable") return "unavailable";
  return typeof word === "string" && Object.hasOwn(ERROR_TEXT, word) ? word : "tool_error";
}

/** initialize に答えた時に付ける印。付けない時は null。 */
export function issueMcpSessionId(request: Request, rpc: Rpc, contentType: string, body: string): string | null {
  if (rpc?.method !== "initialize" || (process.env.MCP_SESSION_ID_ENABLED ?? "").trim().toLowerCase() === "false") return null;
  if (isNoSessionVersion(request) || mcpFailure({ contentType, body }) !== null) return null;
  const client = clientOf(request, rpc);
  return client === CRAWLER_CLIENT || client === SELF_MONITOR_CLIENT ? null : randomUUID();
}

function stepOf(rpc: Rpc, result: McpStepResult): string | null {
  if (rpc?.method === "server/discover") return mcpFailure(result) === null ? "open" : null;
  const name = obj(rpc?.params).name;
  const what = rpc?.method === "tools/list" ? "list" : rpc?.method !== "tools/call" ? null : typeof name === "string" && TOOLS.has(name) ? name : "unknown_tool";
  if (!what) return null;
  const failure = mcpFailure(result);
  if (failure !== null) return `fail/${what}/${failure}`;
  return what === "list" ? "list/ok" : `ok/${what}`;
}

/** 1 つの要求の段を、応答の後に残す。issued は、この要求で新しく出した印。 */
export function recordMcpStep(request: Request, rpc: Rpc, result: McpStepResult, issued: string | null = null): void {
  if (!entryStepsEnabled()) return;
  runAfterResponse(() => writeStep(request, rpc, result, issued).catch(logAndSwallowSafe("mcp_steps.record")));
}

async function writeStep(request: Request, rpc: Rpc, result: McpStepResult, issued: string | null): Promise<void> {
  const client = `${clientOf(request, rpc)}${isKeylessRequest(request.headers) ? "" : "+key"}`;
  const entry = new URL(request.url).pathname.endsWith("/mcp/pay") ? "open.pay" : "open";
  const step = issued ? `${entry}/${client}` : stepOf(rpc, result);
  if (!step) return;
  const modern = isNoSessionVersion(request);
  const session = modern ? null : (issued ?? request.headers.get("mcp-session-id")?.trim());
  // 毎分の枠で断った要求には接続ごとの行を作らない。印は呼び手が選べるので、枠の外で行が際限なく増える。
  const overLimit = "stopped" in result && result.stopped === "minute_limit";
  if (!session || overLimit) {
    await countEntry("mcp_step", `${modern ? "no_session_version" : session ? "session" : "no_session"}/${step === "open" ? entry : step}`, client);
    return;
  }
  const db = getDb();
  const day = utcDay();
  const hash = funnelCallerHash(`mcp:${session.slice(0, 128)}`, day);
  if (!db || !hash) return;
  await db.execute(sql`
    INSERT INTO funnel_events (day, caller_hash, tool_name, occurred_at)
    VALUES (${day}::date, ${hash}, ${step}, now())
  `);
}
