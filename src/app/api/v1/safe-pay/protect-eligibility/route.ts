import { NextRequest } from "next/server";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { mcpDeps } from "@/lib/mcp/deps";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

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
    const unavailable = protectUnavailableBody("bridge_unavailable");
    const h: Record<string, string> = { "Cache-Control": "no-store" };
    if (unavailable.retry_after_seconds !== null) h["Retry-After"] = String(unavailable.retry_after_seconds);
    return Response.json(unavailable, { status: 503, headers: h });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;