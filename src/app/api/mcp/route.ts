// ============================================================
// MCP の入口（2026-10-28・要件書 v3 §2）。公開の URL は https://vet402.com/mcp（next.config.ts の rewrite）。
// 2026-12-29: 道具を 3 つに絞った https://vet402.com/mcp/pay（./pay/route.ts）も、このファイルの handler を通る。
//
// 読むだけ・無料・鍵なし。tool は src/lib/mcp/tools.ts（① check_x402_seller・③ check_my_x402_endpoint・
// ② find_x402_sellers）。版は 2025-06-18（initialize あり）と 2026-07-28（ステートレス・server/discover）の 2 つを
// mcp-handler（@modelcontextprotocol/server の stateless 経路）が受ける。セッションは持たない。
// 2026-12-30: initialize の答えに乱数の Mcp-Session-Id を付ける（src/lib/kpi/mcp-steps.ts）。数えるためだけの印で、サーバーは覚えず、答えも変えない。
//
// 守り（§2.3）:
//   - MCP_ENABLED=false なら全部の要求に 503 mcp_disabled
//   - CORS は開ける（2026-11-22・オーナー「開けて」・WORK_ORDERS「vet402.com/mcp をブラウザから呼べるようにする」）。
//     全部の応答に Access-Control-Allow-Origin: * を付け、資格情報（cookie）は許可しない。OPTIONS は 204 と許可ヘッダー。
//     Origin で断らない理由: 公開ドメインの HTTPS なので DNS rebinding で手元のサーバーに届く筋が無く、
//     道具は読むだけ・鍵なし・cookie を使わない。枠（IP ごと）はそのまま効く
//   - GET と DELETE は 405
//   - 本文は 64KB まで（SDK の既定は 4MB で、mcp-handler からは変えられない）。JSON-RPC の batch 配列は受けない
//   - 枠: bucket mcp（MCP_RATE_PER_MIN・既定 120/分/IP）と、② は bucket mcp_find（MCP_FIND_RATE_PER_MIN・既定 30）、
//     ③ は bucket mcp_seller（MCP_SELLER_RATE_PER_MIN・既定 30）、
//     check_payment_proof は POST /api/v1/payment-proof と同じ bucket payment-proof（20/分/IP）、
//     check_after_payment は POST /api/v1/after-pay と同じ bucket after-pay（20/分/IP）。
//     request_payment_approval は bucket approve-request（10/分/IP）、get_payment_approval は bucket approve-get（30/分/IP）。
//     check_github_repo は bucket mcp_github_repo（6/分/IP。1 回で最大 64MB を GitHub から受け取る）。
//     超えたら HTTP 429 と JSON-RPC の -32029（message は rate_limited、data.retry_after_s）。
//     check_x402_seller が桶 mcp で当たったときだけ、data に paid/check の次の一手を足す。文の回数は桶 mcp。他の tool には付けない。
//   - DB を読めなかったら 503 temporarily_unavailable・Retry-After 30
//   - 要求ごとに server と transport を作る（共有しない）。応答は全部読み切ってから返す（SSE を開けっぱなしにしない）
// 自分の HTTP API を経由しない（ライブラリの関数を直接呼ぶ）。
// 多くの tool は DB だけを読む。外も読む tool（チェーンの RPC・売り手の 402・Circle など）の一覧は docs/openapi.yaml の /mcp にある。
// ログは logServerErrorSafe だけ。入力の URL・IP・UA の生の値は出さない。
// ============================================================
import { NextResponse, type NextRequest } from "next/server";
import { recordMcpHostLookup } from "@/lib/api/host-lookup";
import { AFTER_PAY_KEYLESS_LIMIT, PAYMENT_PROOF_KEYLESS_LIMIT } from "@/lib/api/keyless-limits";
import { mcpCheckRateLimitedNextStep } from "@/lib/api/next-step";
import { configuredPositiveInt, mcpBucketLimit, mcpBucketWindowMs } from "@/lib/mcp/public-limits";
import { publicRateLimit } from "@/lib/api/public-route";
import { mcpClientUsageLabel, mcpInitializeUsageLabel, isKeylessRequest, isOwnPageRequest, recordMcpUsage, type McpUsageRoute } from "@/lib/api/client-usage";
import { scheduleKeylessCallerRecord } from "@/lib/api/keyless-callers";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { mcpDeps } from "@/lib/mcp/deps";
import { userApprovalCapFromUrl } from "@/lib/approve/user-cap";
import { FIND_TOOL_ENABLED, TOOL_NAMES, type McpRequestState } from "@/lib/mcp/tools";
import { GATEWAY_PAY_PLAN_TOOL, gatewayPayPlanEnabled } from "@/lib/mcp/gateway-pay-plan";
import { APPROVE_GET_PER_MIN, APPROVE_REQUEST_PER_MIN } from "@/lib/approve/rate-limit";
import { CHECK_GITHUB_REPO_PER_MIN } from "@/lib/mcp/check-github-repo";
import { FULL_ENTRY, type McpEntry } from "@/lib/mcp/entries";
import { createEntryHandler } from "@/lib/mcp/entry-handler";
import { MCP_SERVER_INFO } from "@/lib/mcp/server-info";
import { withToolNameHint } from "@/lib/mcp/tool-name-hint";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { keylessDailyMcpGate, resolveCallerKey, resolveValidApiKeyId } from "@/lib/keyless-daily/gate";
import { scheduleFunnelEvent } from "@/lib/kpi/funnel-events";
import { MCP_SESSION_HEADER, issueMcpSessionId, recordMcpStep } from "@/lib/kpi/mcp-steps";
import { recordKeyedClientUsageAfterAuth } from "@/lib/api/client-usage-keyed";
import { keyedRequestResult, markKeyedRequest } from "@/lib/api/keyed-request";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";

export { MCP_SERVER_INFO };

export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const MCP_MAX_BODY_BYTES = 64 * 1024;
export const MCP_RATE_LIMIT_CODE = -32029;
const methodNotAllowedText = (entry: McpEntry) =>
  `Method not allowed. Send POST with a JSON-RPC body to ${entry.url}. Docs: https://vet402.com/docs/mcp`;
const DEFAULT_FIND_RATE_PER_MIN = 30;
const DEFAULT_SELLER_RATE_PER_MIN = 30;
/** gateway_pay_plan reads Circle up to 4 times per call (balances + up to 3 estimates), so it has its own lower bucket. */
export const DEFAULT_GATEWAY_RATE_PER_MIN = 15;
const UNAVAILABLE_RETRY_AFTER_S = 30;
const NO_STORE = { "Cache-Control": "no-store" };

const COUNTED_TOOLS: Record<string, Exclude<McpUsageRoute, "mcp:initialize">> = {
  [TOOL_NAMES.checkSeller]: "mcp:check_x402_seller",
  [TOOL_NAMES.checkEndpoint]: "mcp:check_my_x402_endpoint",
  [TOOL_NAMES.findSellers]: "mcp:find_x402_sellers",
  [TOOL_NAMES.safePayPlan]: "mcp:safe_pay_plan",
  // 2026-12-23 オーナー承認。旗（GATEWAY_PAY_PLAN_ENABLED）が無い間は道具が登録されず、
  // 応答が JSON-RPC の error になるので、知らない道具と同じく数えない（hasRpcResult。tests/gateway-pay-plan.test.ts）。
  [GATEWAY_PAY_PLAN_TOOL]: "mcp:gateway_pay_plan",
  // check_8004_agent は数えない（数えるならプライバシーポリシーの列挙に足す。法務の文なのでオーナー承認の後・2026-11-18）。
};

const ERC8004_CHECK_RL_LIMIT = 30;
/** check_concordium_agent は外の vet402-concordium を読むので、1 分 30 回の別枠を持つ。 */
const CONCORDIUM_CHECK_RL_LIMIT = 30;
const NEARAI_CHECK_RL_LIMIT = 30;

function mcpEnabled(): boolean {
  const v = (process.env.MCP_ENABLED ?? "").trim().toLowerCase();
  return !(v === "false" || v === "0" || v === "off");
}

function perMin(raw: string | undefined, fallback: number): number {
  return configuredPositiveInt(raw, fallback);
}

function disabled(): NextResponse {
  return NextResponse.json({ error: "mcp_disabled" }, { status: 503, headers: NO_STORE });
}

/** Origin が付いていて自サイトでなければ拒否する。付いていない要求（サーバー間）は通す。 */
/** ブラウザから呼べるようにする CORS（資格情報なし）。 */
export const MCP_CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, retry-after, ratelimit-limit, ratelimit-remaining, ratelimit-reset",
  "Access-Control-Max-Age": "86400",
};

function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(MCP_CORS_HEADERS)) res.headers.set(k, v);
  res.headers.delete("access-control-allow-credentials");
  return res;
}

function methodNotAllowed(entry: McpEntry): NextResponse {
  return NextResponse.json(
    { jsonrpc: "2.0", id: null, error: { code: -32000, message: methodNotAllowedText(entry) } },
    { status: 405, headers: { ...NO_STORE, Allow: "POST" } },
  );
}

function jsonRpcError(status: number, id: unknown, code: number, message: string, headers: Record<string, string> = {}, data?: unknown) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: data === undefined ? { code, message } : { code, message, data } },
    { status, headers: { ...NO_STORE, ...headers } },
  );
}

/** 本文を上限まで読む。超えたら null。 */
async function readBodyCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MCP_MAX_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MCP_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

type Rpc = { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown; clientInfo?: { name?: unknown; version?: unknown } } };

function parseRpc(text: string): Rpc | Rpc[] | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (Array.isArray(v)) return v as Rpc[];
    return v && typeof v === "object" ? (v as Rpc) : null;
  } catch {
    return null;
  }
}

/** 応答の本文（JSON か SSE の data 行）に JSON-RPC の result があるか。 */
function hasRpcResult(contentType: string, text: string): boolean {
  const bodies = contentType.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
    : [text];
  for (const b of bodies) {
    try {
      const v = JSON.parse(b) as { result?: unknown };
      if (v && typeof v === "object" && "result" in v) return true;
    } catch {
      // 読めない行は数えない
    }
  }
  return false;
}

/**
 * 数える（§2.4）: HTTP 200・result のある応答だけ。initialize は clientInfo と UA（mcpInitializeUsageLabel）、tools/call は UA から client を決める。
 * 自己申告の値なので、利用者数や採用の証拠として外に出さない。
 */
function countUsage(request: Request, rpc: Rpc, contentType: string, text: string, state: McpRequestState): void {
  if (!hasRpcResult(contentType, text)) return;
  if (rpc.method === "initialize") {
    const info = rpc.params?.clientInfo;
    const name = typeof info?.name === "string" ? info.name.slice(0, 200) : "";
    const version = typeof info?.version === "string" ? info.version.slice(0, 40) : "";
    // 2026-11-29: clientInfo だけでは 96% が other だった。UA も読み、巡回（crawler）と実行環境を分ける（値は決まった名前だけ）。
    recordMcpUsage(
      mcpInitializeUsageLabel(name ? (version ? `${name}/${version}` : name) : null, request.headers.get("user-agent")),
      "mcp:initialize",
    );
    return;
  }
  if (rpc.method === "tools/call" && typeof rpc.params?.name === "string") {
    const route = COUNTED_TOOLS[rpc.params.name];
    if (!route) return;
    const client = mcpClientUsageLabel(request.headers.get("user-agent"), isOwnPageRequest(request.headers));
    recordMcpUsage(client, route, state.usageNetwork);
    if (
      rpc.params.name === TOOL_NAMES.checkSeller ||
      rpc.params.name === TOOL_NAMES.findSellers ||
      rpc.params.name === TOOL_NAMES.safePayPlan
    ) {
      scheduleFunnelEvent(request, rpc.params.name);
    }
    // WO-1（2026-11-29）: 道具を呼んだ MCP の呼び手も週の呼び手の数に入れる（initialize は数えない）。
    if (isKeylessRequest(request.headers)) scheduleKeylessCallerRecord(request.headers);
    if (isKeylessRequest(request.headers)) return;
    // 2026-12-14: 鍵つきの道具の呼び出しは client_usage_keyed_daily にも同じ client・route で足す（有効な鍵のときだけ）。
    // 日の枠の関門が既に鍵を照合していればその結果を使い、していなければ応答の後に 1 回だけ照合する。
    const known = keyedRequestResult(request);
    recordKeyedClientUsageAfterAuth(
      request,
      route,
      (copy) => (known !== undefined ? Promise.resolve(known) : resolveValidApiKeyId(copy)),
      client,
    );
  }
}

/** 入口ごとの 4 つの口。/mcp/pay（./pay/route.ts）も同じ関数を通すので、上限・数え方・断り方は 1 つしかない。 */
export function mcpEntryHandlers(entry: McpEntry) {
  return {
    POST: async (request: NextRequest): Promise<Response> => withCors(await handlePost(request, entry)),
    GET: async (request: NextRequest): Promise<Response> => withCors(await handleGet(request, entry)),
    OPTIONS: async (): Promise<Response> => withCors(new Response(null, { status: 204, headers: NO_STORE })),
    DELETE: async (): Promise<Response> => withCors(mcpEnabled() ? methodNotAllowed(entry) : disabled()),
  };
}

const full = mcpEntryHandlers(FULL_ENTRY);

export async function POST(request: NextRequest): Promise<Response> {
  return full.POST(request);
}

async function handlePost(request: NextRequest, entry: McpEntry): Promise<Response> {
  if (!mcpEnabled()) return disabled();

  const text = await readBodyCapped(request);
  if (text === null) return jsonRpcError(413, null, -32600, "request_too_large");
  const rpc = parseRpc(text);
  // 2025-06-18 から JSON-RPC の batch は無い。配列を受けると、1 回の要求で枠を越えて tool を呼べてしまう。
  if (Array.isArray(rpc)) return jsonRpcError(400, null, -32600, "batch_not_supported");
  const id = rpc?.id ?? null;
  const tool = rpc?.method === "tools/call" ? rpc.params?.name : undefined;

  const gate = await publicRateLimit(request, "mcp", mcpBucketLimit(), mcpBucketWindowMs());
  if (!gate.ok) {
    recordMcpStep(request, rpc, { stopped: gate.response.status === 429 ? "minute_limit" : "unavailable" });
    return rateLimitedOrUnavailable(gate.response, id, tool, "mcp");
  }
  // 重い 2 本は、全体の枠に加えて別の低い枠を持つ（② は LIKE の全件走査、③ はホストごとの出品の走査）。
  const extra =
    tool === TOOL_NAMES.checkPayment
      ? { bucket: "payment-proof", limit: PAYMENT_PROOF_KEYLESS_LIMIT }
      : tool === TOOL_NAMES.checkAfterPayment
        ? { bucket: "after-pay", limit: AFTER_PAY_KEYLESS_LIMIT }
      : tool === TOOL_NAMES.check8004
        ? { bucket: "erc8004-check", limit: ERC8004_CHECK_RL_LIMIT }
        : tool === TOOL_NAMES.checkConcordium
          ? { bucket: "concordium-check", limit: CONCORDIUM_CHECK_RL_LIMIT }
          : tool === TOOL_NAMES.checkNearAi
            ? { bucket: "nearai-check", limit: NEARAI_CHECK_RL_LIMIT }
            : FIND_TOOL_ENABLED && tool === TOOL_NAMES.findSellers
          ? { bucket: "mcp_find", limit: perMin(process.env.MCP_FIND_RATE_PER_MIN, DEFAULT_FIND_RATE_PER_MIN) }
          : tool === TOOL_NAMES.checkEndpoint
            ? { bucket: "mcp_seller", limit: perMin(process.env.MCP_SELLER_RATE_PER_MIN, DEFAULT_SELLER_RATE_PER_MIN) }
            : tool === TOOL_NAMES.requestPaymentApproval
              ? { bucket: "approve-request", limit: APPROVE_REQUEST_PER_MIN }
              : tool === TOOL_NAMES.checkGithubRepo
                ? { bucket: "mcp_github_repo", limit: CHECK_GITHUB_REPO_PER_MIN }
              : tool === TOOL_NAMES.getPaymentApproval
              ? { bucket: "approve-get", limit: APPROVE_GET_PER_MIN }
              : gatewayPayPlanEnabled() && tool === GATEWAY_PAY_PLAN_TOOL
                ? { bucket: "mcp_gateway", limit: perMin(process.env.MCP_GATEWAY_RATE_PER_MIN, DEFAULT_GATEWAY_RATE_PER_MIN) }
                : null;
  if (extra) {
    const more = await publicRateLimit(request, extra.bucket, extra.limit, 60_000);
    if (!more.ok) {
      recordMcpStep(request, rpc, { stopped: more.response.status === 429 ? "minute_limit" : "unavailable" });
      return rateLimitedOrUnavailable(more.response, id, tool, extra.bucket);
    }
  }

  const knownKey = keyedRequestResult(request);
  let apiKeyId: string | undefined;
  let keyStoreUnread = false;
  if (typeof tool === "string") {
    if (knownKey === undefined) {
      const callerKey = await resolveCallerKey(request);
      apiKeyId = callerKey.apiKeyId ?? undefined;
      keyStoreUnread = callerKey.storeUnread;
      markKeyedRequest(request, apiKeyId ?? null);
    } else {
      apiKeyId = knownKey ?? undefined;
    }
  }

  if (typeof tool === "string" && keylessDailyEnabled()) {
    const dailyBlocked = await keylessDailyMcpGate(request, tool, { hasValidKey: apiKeyId !== undefined });
    if (dailyBlocked) {
      recordMcpStep(request, rpc, { stopped: "daily_limit" });
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(gate.headers)) headers[k] = v;
      const message = { jsonrpc: "2.0", id: id ?? null, result: dailyBlocked };
      // 道具の答えと同じ形で返す。両方を受ける呼び手（MCP の決まり）には、成功と同じ event: message の 1 件。
      const accept = request.headers.get("accept") ?? "";
      if (accept.includes("text/event-stream") && accept.includes("application/json")) {
        return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, { status: 200, headers: { ...NO_STORE, ...headers, "Content-Type": "text/event-stream" } });
      }
      return NextResponse.json(message, { status: 200, headers: { ...NO_STORE, ...headers } });
    }
  }

  const state: McpRequestState = { unavailable: false, sentArguments: rpc?.method === "tools/call" ? rpc.params?.arguments : undefined };
  const deps = {
    ...mcpDeps(),
    apiKeyId: apiKeyId ?? undefined,
    // 鍵の表が読めない時は、その鍵の名簿を見ていない。受取先が誰かの名簿に載っていれば答えない。
    manualListSession: new ManualListLookupSession(
      keyStoreUnread ? () => Promise.reject(new Error("manual_list_unavailable")) : undefined,
    ),
    // 利用者が接続の URL で下げた承認の上限（J2 #8）。下げるだけで、5 USDC より上には上がらない。
    approvalUserCap: userApprovalCapFromUrl(request.url),
    captureUsageNetwork: (network: string) => {
      state.usageNetwork = network;
    },
  };
  // 要求ごとに作る（server・transport を要求の間で共有しない）。
  const handler = createEntryHandler(entry, deps, state);
  let res: Response;
  let body: string;
  try {
    const forward = new Headers(request.headers);
    forward.delete("content-length");
    res = await handler(new Request(request.url, { method: "POST", headers: forward, body: text }));
    body = await res.text();
    if (state.unavailable) recordMcpStep(request, rpc, { stopped: "unavailable" });
  } catch (error) {
    logServerErrorSafe("mcp.handler", error);
    recordMcpStep(request, rpc, { stopped: "unavailable" });
    return unavailable();
  }
  if (state.unavailable) return unavailable();
  body = withToolNameHint(body, tool, entry);

  const headers = new Headers(NO_STORE);
  const ct = res.headers.get("content-type");
  if (ct) headers.set("Content-Type", ct);
  for (const [k, v] of Object.entries(gate.headers)) headers.set(k, v);
  if (res.status === 200 && rpc && !Array.isArray(rpc)) countUsage(request, rpc, ct ?? "", body, state);
  if (res.status === 200) recordMcpHostLookup(request.headers, rpc, ct ?? "", body);
  const session = issueMcpSessionId(request, rpc, ct ?? "", body);
  if (session) headers.set(MCP_SESSION_HEADER, session);
  recordMcpStep(request, rpc, { contentType: ct ?? "", body }, session);
  return new Response(body, { status: res.status, headers });
}

function unavailable(): NextResponse {
  return NextResponse.json(
    { error: "temporarily_unavailable" },
    { status: 503, headers: { ...NO_STORE, "Retry-After": String(UNAVAILABLE_RETRY_AFTER_S) } },
  );
}

/** publicRateLimit の素の JSON を、MCP の形に包み直す。429 は JSON-RPC の -32029、枠ストアの不通（503）はそのまま。
 *  check_x402_seller が桶 mcp で 429 のときだけ、paid/check の次の一手を data に足す。error.message は rate_limited のまま。 */
async function rateLimitedOrUnavailable(response: NextResponse, id: unknown, tool: unknown, bucket: string): Promise<Response> {
  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    if (k.toLowerCase().startsWith("ratelimit-") || k.toLowerCase() === "retry-after") headers[k] = v;
  });
  if (response.status !== 429) {
    return NextResponse.json({ error: "temporarily_unavailable" }, { status: 503, headers: { ...NO_STORE, ...headers } });
  }
  const retry = Number(headers["retry-after"] ?? headers["Retry-After"] ?? "60");
  const data: Record<string, unknown> = { retry_after_s: Number.isFinite(retry) ? retry : 60 };
  if (bucket === "mcp" && tool === TOOL_NAMES.checkSeller) Object.assign(data, mcpCheckRateLimitedNextStep());
  return jsonRpcError(429, id, MCP_RATE_LIMIT_CODE, "rate_limited", headers, data);
}

export async function OPTIONS(): Promise<Response> {
  return full.OPTIONS();
}

export async function GET(request: NextRequest): Promise<Response> {
  return full.GET(request);
}

async function handleGet(request: NextRequest, entry: McpEntry): Promise<Response> {
  if (!mcpEnabled()) return disabled();
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("text/html")) {
    return NextResponse.redirect(new URL("/docs/mcp", request.url), {
      status: 303,
      headers: NO_STORE,
    });
  }
  return methodNotAllowed(entry);
}

export async function DELETE(): Promise<Response> {
  return full.DELETE();
}
