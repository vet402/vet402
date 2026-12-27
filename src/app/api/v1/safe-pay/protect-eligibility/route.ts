import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { mcpDeps } from "@/lib/mcp/deps";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** 1回の問いで売り手の URL を読みに行くことがあるので、IP ごとに数える。 */
const RL_LIMIT = 30;
const RL_WINDOW_MS = 60_000;

function parseBody(json: unknown): { ok: true; value: Parameters<typeof runSafePayProtectEligibility>[1] } | { ok: false } {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { ok: false };
  const o = json as Record<string, unknown>;
  const url = typeof o.url === "string" ? o.url.trim() : "";
  if (!url || !isHttpsAbsoluteUrl(url)) return { ok: false };
  if (o.amount_usd !== undefined && o.amount_usd !== null) {
    if (typeof o.amount_usd !== "number" || !Number.isFinite(o.amount_usd) || o.amount_usd <= 0 || o.amount_usd > 1e9) {
      return { ok: false };
    }
  }
  const protect_mode = o.protect_mode === "require" || o.protect_mode === "optional" ? o.protect_mode : "optional";
  const force_single_order = o.force_single_order === true;
  const method = typeof o.method === "string" && /^[A-Za-z]{1,10}$/.test(o.method) ? o.method : undefined;
  return {
    ok: true,
    value: {
      url,
      method,
      amount_usd: o.amount_usd as number | null | undefined,
      force_single_order,
      protect_mode,
    },
  };
}

export async function POST(request: NextRequest) {
  const limited = await consumeIpRateLimit(`protect-eligibility:${getClientIp(request) ?? "unknown"}`, RL_LIMIT, RL_WINDOW_MS);
  if (!limited.allowed) {
    return Response.json(
      limited.unavailable
        ? { code: "E_UNAVAILABLE", message: "This check cannot be answered right now. Try again in a minute." }
        : { code: "E_RATE_LIMITED", message: "Too many requests from this network. Try again in a minute." },
      { status: limited.unavailable ? 503 : 429, headers: { "Cache-Control": "no-store", ...ipRateLimitHeaders(limited) } },
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ code: "E_BAD_REQUEST", message: "Invalid JSON body." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const parsed = parseBody(body);
  if (!parsed.ok) {
    return Response.json({ code: "E_BAD_REQUEST", message: "Invalid protect eligibility request." }, {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    const out = await runSafePayProtectEligibility(mcpDeps(), parsed.value);
    if (!out.enabled) {
      return Response.json({ code: "E_NOT_ENABLED", message: "Protect plan routing is not enabled on this deployment." }, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (out.status === 503) {
      const h: Record<string, string> = { "Cache-Control": "no-store" };
      if (out.unavailable.retry_after_seconds !== null) h["Retry-After"] = String(out.unavailable.retry_after_seconds);
      return Response.json(out.unavailable, { status: 503, headers: h });
    }
    return Response.json(
      { url: out.plan_url, protect: out.eval.protect, next_action: out.eval.next_action },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    logServerErrorSafe("safe-pay.protect-eligibility", error);
    if (error instanceof Error && error.message === "manual_list_unavailable") {
      return Response.json(
        { code: "E_UNAVAILABLE", message: "This check cannot be answered right now. Try again in a minute." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json(
      { code: "E_INTERNAL", message: "Protect eligibility check failed." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;