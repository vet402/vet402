import type { NextRequest } from "next/server";
import { authenticateApiRequest, type AuthenticatedContext } from "@/lib/api/guard";
import { getClientIp } from "@/lib/api/client-ip";
import { keylessDailyIpHash } from "@/lib/api/keyless-callers";
import { utcDay } from "@/lib/api/keyless-week";
import { TOOL_NAMES } from "@/lib/mcp/tools";
import { buildKeylessDailyLimitResponse } from "./limit-response";
import { keylessDailyLimitFields } from "./limit-body";
import { handleKeylessDailyOveragePayment, type OveragePaymentDeps } from "./overage-payment";
import { keylessDailyAppliesToRequest, tryConsumeKeylessDailyFreeSlot } from "./usage";

export type KeylessDailyLedgerRoute = "overage:decision" | "overage:resource-decision";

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
  opts: { hasValidKey?: boolean } = {},
): Promise<Response | null> {
  if (!keylessDailyAppliesToRequest(request, opts)) return null;

  // HEAD never takes a payment: a settled charge must always come with a body.
  if (request.method !== "HEAD" && hasOveragePaymentHeaders(request)) {
    return handleKeylessDailyOveragePayment(request, rateHeaders, ledgerRoute, answer, deps);
  }

  const ip = getClientIp(request);
  const ipHash = await keylessDailyIpHash(ip);
  if (!ipHash) return null;

  const slot = await tryConsumeKeylessDailyFreeSlot(ipHash, utcDay());
  if (slot === "unavailable") return null;
  if (slot === "exceeded") {
    return buildKeylessDailyLimitResponse(request, rateHeaders);
  }
  return null;
}

export function isKeylessDailyCountableMcpTool(toolName: string): boolean {
  return toolName.length > 0 && toolName !== TOOL_NAMES.checkSeller;
}

/** MCP: JSON-RPC result with isError (HTTP stays 200). */
export function keylessDailyMcpLimitResult(): {
  content: { type: "text"; text: string }[];
  isError: true;
} {
  const fields = keylessDailyLimitFields();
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

  const slot = await tryConsumeKeylessDailyFreeSlot(ipHash, utcDay());
  if (slot === "unavailable") return null;
  if (slot === "exceeded") return keylessDailyMcpLimitResult();
  return null;
}

/**
 * Id of a real API key, or null. Empty, MPP (`Payment …`) and unknown Authorization
 * values are null, so they stay under the daily cap. One call is one lookup.
 */
export async function resolveValidApiKeyId(request: Request): Promise<string | null> {
  return (await resolveValidApiKeyContext(request))?.apiKeyId ?? null;
}

/**
 * The authenticated key (id, owner, plan), or null under the same rules as resolveValidApiKeyId.
 * GET /api/v1/decision?url= uses the plan to draw one unit from the monthly quota (2026-12-05).
 */
export async function resolveValidApiKeyContext(request: Request): Promise<AuthenticatedContext | null> {
  const auth = (request.headers.get("authorization") ?? "").trim();
  if (auth === "" || auth.startsWith("Payment ")) return null;
  try {
    const result = await authenticateApiRequest(request);
    if (!result.ok) return null;
    return result.ctx.apiKeyId ? result.ctx : null;
  } catch {
    return null;
  }
}

/**
 * True only for a real API key. Empty, MPP (`Payment …`) and unknown Authorization
 * values are all false, so they stay under the daily cap.
 */
export async function requestHasValidApiKey(request: Request): Promise<boolean> {
  return (await resolveValidApiKeyId(request)) !== null;
}
