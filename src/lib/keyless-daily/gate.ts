// ============================================================
// KeylessDailyLedgerRoute、keylessDailyHttpGate、isKeylessDailyCountableMcpTool、keylessDailyMcpLimitResult、keylessDailyMcpGate、resolveValidApiKeyId、resolveValidApiKeyContext、ApiKeyAttempt、ほか 2 個 を export する。
// 入口: KeylessDailyLedgerRoute、keylessDailyHttpGate、isKeylessDailyCountableMcpTool、keylessDailyMcpLimitResult、keylessDailyMcpGate、resolveValidApiKeyId、resolveValidApiKeyContext、ApiKeyAttempt、resolveApiKeyAttempt、requestHasValidApiKey。
// ============================================================
import type { NextRequest } from "next/server";
import { authenticateApiRequest, type AuthenticatedContext } from "@/lib/api/guard";
import { getClientIp } from "@/lib/api/client-ip";
import { keylessDailyIpHash } from "@/lib/api/keyless-callers";
import { utcDay } from "@/lib/api/keyless-week";
import { TOOL_NAMES } from "@/lib/mcp/tools";
import { recordKeylessDailyLimitClientUsage } from "@/lib/api/client-usage";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { signedJson } from "@/lib/signing/response-signature";
import { buildKeylessDailyLimitResponse } from "./limit-response";
import { keylessDailyLimitFields, keylessDailyLimitLead, keylessDailyMcpWayOn, MCP_WAY_ON } from "./limit-body";
import { handleKeylessDailyOveragePayment, type OveragePaymentDeps } from "./overage-payment";
import { LEDGER_ROUTE_SURFACE, mcpDailyLimitUsageRoute, type KeylessDailyLedgerRoute } from "./limit-route";
import { keylessDailyAppliesToRequest, tryConsumeKeylessDailyFreeSlot } from "./usage";

export type { KeylessDailyLedgerRoute } from "./limit-route";

function hasOveragePaymentHeaders(request: Request): boolean {
  if (request.headers.get("PAYMENT-SIGNATURE")) return true;
  return (request.headers.get("Authorization") ?? "").startsWith("Payment ");
}

/**
 * HTTP decision paths: returns a ready Response when the caller must stop (402/429/200 paid),
 * or null when the handler should run (free slot consumed or feature inactive).
 */
export async function keylessDailyHttpGate(
  request: NextRequest,
  rateHeaders: Record<string, string>,
  ledgerRoute: KeylessDailyLedgerRoute,
  answer: () => Promise<Response>,
  deps?: OveragePaymentDeps,
  /** preview: 支払いを求める前に判定の有無を見る読み（保存も数えもしない）。無ければ answer を使う（/check・decision は handler に副作用が無い）。 */
  opts: {
    hasValidKey?: boolean;
    preview?: () => Promise<Response>;
    /** 監査5 L1: 上限の先の判定なしの記録なし 200 を、上限前の同じ問いと同じ数え方で数える（route が上限前と同じ記録を渡す）。 */
    recordNoVerdictUsage?: () => void;
  } = {},
): Promise<Response | null> {
  if (!keylessDailyAppliesToRequest(request, opts)) return null;

  // HEAD never takes a payment: a settled charge must always come with a body.
  if (request.method !== "HEAD" && hasOveragePaymentHeaders(request)) {
    return handleKeylessDailyOveragePayment(request, rateHeaders, ledgerRoute, answer, deps);
  }

  const ip = getClientIp(request);
  const ipHash = await keylessDailyIpHash(ip);
  if (!ipHash) return null;

  const surface = LEDGER_ROUTE_SURFACE[ledgerRoute];
  const slot = await tryConsumeKeylessDailyFreeSlot(ipHash, "check", utcDay(), surface.usage);
  // unavailable: 分あたりの枠が先に拒否する。日次枠の表だけ読めない小さい障害で、確認できる問いを全員止めない。
  if (slot === "unavailable") return null;
  if (slot === "exceeded") {
    // 2026-12-14（特命A 案1）: 支払いを求める前に答えを引く。分あたりの上限（publicRateLimit）はこの関数の前に route が掛ける。
    // 判定の無い問い（isNoVerdictAnswer: 目録に無い・network 不一致）には支払いを求めず、無料の答えと同じ「記録なし」の 200 に
    // get_key_url（?ref=）を足して返す。200 以外（4xx・5xx）もそのまま返す（払わせない）。402 は判定のある問いだけで、本文と
    // ヘッダには判定の中身を一切出さない（buildKeylessDailyLimitResponse は枠と払い方だけ）。
    const pre = await (opts.preview ?? answer)();
    if (pre.status !== 200) return pre;
    const preBody = (await pre.clone().json().catch(() => null)) as unknown;
    if (isNoVerdictAnswer(preBody)) {
      opts.recordNoVerdictUsage?.();
      return noRecordPastLimit(request, pre, preBody as Record<string, unknown>, surface.ref);
    }
    // 2026-12-13: get_key_url に ?ref= を付ける（鍵の作成を 7 日数える・limit-ref.ts）。出どころは呼ばれた口。
    const res = await buildKeylessDailyLimitResponse(request, rateHeaders, surface.ref, { mpp: surface.mpp });
    // 超えた応答は 1 回だけ。レールがあれば 402、無ければ 429。本文は触らない。status では落とさない。
    // 分あたりの 429 は publicRateLimit が先に返し、この分岐には来ない。支払いヘッダ付きは上の決済経路。
    recordKeylessDailyLimitClientUsage(surface.usage);
    return res;
  }
  return null;
}

/** 上限を超えた呼び出しへの「記録なし」の 200。無料の答えと同じ本文に get_key_url を足し、署名し直す。 */
function noRecordPastLimit(
  request: Request,
  pre: Response,
  body: Record<string, unknown>,
  ref: Parameters<typeof keylessDailyLimitFields>[1],
): Response {
  const headers = new Headers(pre.headers);
  headers.delete("content-length");
  headers.delete("Vet402-Signature");
  const getKeyUrl = keylessDailyLimitFields(false, ref).get_key_url;
  return signedJson(request, { ...body, get_key_url: getKeyUrl }, { status: 200, headers });
}

export function isKeylessDailyCountableMcpTool(toolName: string): boolean {
  return toolName.length > 0 && toolName !== TOOL_NAMES.checkSeller;
}

/**
 * 2026-12-14: /check?url= のページがサーバーで判定を描く読みも数える。2026-12-28 から MCP の道具と同じ枠（/api/v1/check とは別）。
 * ページは鍵を持たないので鍵なしと同じ。"exceeded" のときページは判定を描かず、枠の理由と鍵の案内（?ref= は c）を出す。
 * 旗が閉じている・IP が読めない・表が無いときは "off"（main と同じく読む）。
 */
export async function keylessDailyCheckPageGate(
  request: Request,
): Promise<{ kind: "off" | "allowed" } | { kind: "exceeded"; fields: ReturnType<typeof keylessDailyLimitFields> }> {
  if (!keylessDailyAppliesToRequest(request)) return { kind: "off" };
  const ipHash = await keylessDailyIpHash(getClientIp(request));
  if (!ipHash) return { kind: "off" };
  const surface = LEDGER_ROUTE_SURFACE["overage:check"];
  const slot = await tryConsumeKeylessDailyFreeSlot(ipHash, "mcp", utcDay(), surface.usage);
  if (slot === "unavailable") return { kind: "off" };
  if (slot === "exceeded") {
    recordKeylessDailyLimitClientUsage(surface.usage);
    return { kind: "exceeded", fields: keylessDailyLimitFields(false, surface.ref, "page") };
  }
  return { kind: "allowed" };
}

/** MCP: JSON-RPC result with isError (HTTP stays 200). */
export function keylessDailyMcpLimitResult(now: Date = new Date()): {
  content: { type: "text"; text: string }[];
  isError: true;
} {
  const { error, limit, message, ...links } = keylessDailyLimitFields(false, "m");
  const lead = keylessDailyLimitLead("m");
  // 今できる事を、鍵の案内より先に言う。
  const fields = { error, limit, message: `${lead}${MCP_WAY_ON}${message.slice(lead.length)}`, ...keylessDailyMcpWayOn(now), ...links };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(fields) }],
  };
}

/**
 * MCP tools/call gate. Returns a synthetic tool result when the daily cap blocks the call,
 * or null to continue into the handler.
 */
export async function keylessDailyMcpGate(
  request: Request,
  toolName: string,
  opts: { hasValidKey?: boolean } = {},
): Promise<ReturnType<typeof keylessDailyMcpLimitResult> | null> {
  if (!keylessDailyAppliesToRequest(request, opts)) return null;
  if (!isKeylessDailyCountableMcpTool(toolName)) return null;
  // MCP has no pay step: a payment header here is not a payment and never skips the cap.

  const ipHash = await keylessDailyIpHash(getClientIp(request));
  if (!ipHash) return null;

  const usageRoute = mcpDailyLimitUsageRoute(toolName);
  const slot = await tryConsumeKeylessDailyFreeSlot(ipHash, "mcp", utcDay(), usageRoute);
  if (slot === "unavailable") return null;
  if (slot === "exceeded") {
    // 2026-12-14: MCP の上限も keyless_daily_limit に数える（route は道具ごと。週の口では HTTP の合計と分けて出す）。
    recordKeylessDailyLimitClientUsage(usageRoute);
    return keylessDailyMcpLimitResult();
  }
  return null;
}

let keyResolveReadCounter: (() => void) | null = null;

/** 試験で resolveValidApiKeyId の呼び出し回数を数える（本番では未設定）。 */
export function __setKeyResolveReadCounterForTests(counter: (() => void) | null): void {
  keyResolveReadCounter = counter;
}

/**
 * Id of a real API key, or null. Empty, MPP (`Payment …`) and unknown Authorization
 * values are null, so they stay under the daily cap. One call is one lookup.
 */
export async function resolveValidApiKeyId(request: Request): Promise<string | null> {
  return (await resolveCallerKey(request)).apiKeyId;
}

/** resolveValidApiKeyId と同じ 1 回の照合。storeUnread は、鍵の表が読めず有効かどうか言えない時だけ true。 */
export async function resolveCallerKey(request: Request): Promise<{ apiKeyId: string | null; storeUnread: boolean }> {
  keyResolveReadCounter?.();
  const attempt = await resolveApiKeyAttempt(request);
  return { apiKeyId: callerKeyIdOf(attempt), storeUnread: attempt.kind === "unavailable" && attempt.storeUnread };
}

function callerKeyIdOf(attempt: ApiKeyAttempt): string | null {
  return attempt.kind === "valid" ? attempt.ctx.apiKeyId : null;
}

/** 名簿を引くための鍵の id。鍵の表が読めない時は投げる（その鍵の名簿を見ていないため）。 */
export function manualListKeyIdOf(attempt: ApiKeyAttempt): string | null {
  if (attempt.kind === "unavailable" && attempt.storeUnread) throw new Error("manual_list_unavailable");
  return callerKeyIdOf(attempt);
}

/**
 * The authenticated key (id, owner, plan), or null under the same rules as resolveValidApiKeyId.
 * GET /api/v1/decision?url= uses the plan to draw one unit from the monthly quota (2026-12-05).
 */
export async function resolveValidApiKeyContext(request: Request): Promise<AuthenticatedContext | null> {
  const attempt = await resolveApiKeyAttempt(request);
  return attempt.kind === "valid" ? attempt.ctx : null;
}

/**
 * What the Authorization header amounts to on a keyless-capable route.
 * - none: no header, MPP (`Payment …`) or a non-Bearer scheme — the keyless path.
 * - valid: a real API key.
 * - rejected: a Bearer key the server could check and refused (401 invalid_api_key). The auth-failure
 *   429 is not used: it also fires when the key store throws, so it cannot say the key is wrong.
 *   2026-12-08 audit P1-1: GET /api/v1/decision returns this instead of
 *   silently treating the caller as keyless (docs say 401 for an invalid key).
 * - unavailable: the key store could not be read (503, 429 or a throw). Callers keep the keyless path,
 *   since "the key is wrong" cannot be said. storeUnread is true for the 503 and the throw, and false for the
 *   429, which a caller can cause by sending wrong keys.
 */
export type ApiKeyAttempt =
  | { kind: "none" }
  | { kind: "valid"; ctx: AuthenticatedContext }
  | { kind: "rejected"; error: Response }
  | { kind: "unavailable"; storeUnread: boolean };

export async function resolveApiKeyAttempt(request: Request): Promise<ApiKeyAttempt> {
  const auth = (request.headers.get("authorization") ?? "").trim();
  if (auth === "" || auth.startsWith("Payment ")) return { kind: "none" };
  const bearer = auth.startsWith("Bearer ");
  try {
    const result = await authenticateApiRequest(request);
    if (result.ok) return result.ctx.apiKeyId ? { kind: "valid", ctx: result.ctx } : { kind: "none" };
    if (!bearer) return { kind: "none" };
    const status = result.error.status;
    if (status === 401) return { kind: "rejected", error: result.error };
    return { kind: "unavailable", storeUnread: status !== 429 };
  } catch {
    return { kind: "unavailable", storeUnread: true };
  }
}

/**
 * True only for a real API key. Empty, MPP (`Payment …`) and unknown Authorization
 * values are all false, so they stay under the daily cap.
 */
export async function requestHasValidApiKey(request: Request): Promise<boolean> {
  return (await resolveValidApiKeyId(request)) !== null;
}
