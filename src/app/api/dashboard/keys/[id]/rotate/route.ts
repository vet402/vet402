import { NextRequest, NextResponse } from "next/server";
import { planEnforcedForKey } from "@/lib/billing/enforced-plan";
import { canManageApiKey, getApiKeyById, rotateApiKey } from "@/lib/db/api-keys";
import { scheduleKeyIssuanceMailForUser } from "@/lib/onboarding/key-issuance-mail";
import { authorizeDashboardRequest, setDashboardSessionCookie } from "@/lib/dashboard/auth";
import { createDashboardSession, deleteDashboardSessionsForApiKey } from "@/lib/dashboard/session";
import { UUID_RE } from "@/lib/validation/uuid";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { allowedSiteOrigin } from "@/lib/site-url";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/dashboard/keys/{id}/rotate — 2026-12-08 audit r2 B. Replaces the key's secret: the old secret stops
 * working at once (401 invalid_api_key) and the new one is returned once. The key id, owner and plan stay, so the
 * monthly quota, prepaid credits, Stripe plan and per-key rows (usage, watchlist, webhooks, lists) stay with it
 * (rotateApiKey in src/lib/db/api-keys.ts).
 *
 * Who may: the same check as revoking — a dashboard session (cookie) and a same-origin request
 * (authorizeDashboardRequest), on a key of the same owner (canManageApiKey). Unlike revoke, the key behind the
 * current session may be rotated: that is the "I lost the key but this browser is still signed in" case.
 * Every dashboard session of that key ends (a browser signed in with a leaked key is signed out); when it is the
 * current session's key, this browser gets a fresh session cookie so the user stays in.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "api_key_not_found" }, { status: 404 });
  }

  const allowed = await canManageApiKey(auth.ctx.apiKeyId, id);
  if (!allowed) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const rotated = await rotateApiKey(id);
  if (!rotated) {
    return NextResponse.json({ error: "api_key_not_found" }, { status: 404 });
  }

  await deleteDashboardSessionsForApiKey(id);
  const key = await getApiKeyById(rotated.id);
  const plan = await planEnforcedForKey(rotated.plan, key?.userId ?? rotated.id);
  const res = NextResponse.json(
    { id: rotated.id, key: rotated.key, plan, rotated: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
  if (id === auth.ctx.apiKeyId) {
    const token = await createDashboardSession(id);
    setDashboardSessionCookie(res, token);
  }
  if (key?.userId) {
    scheduleKeyIssuanceMailForUser({
      userId: key.userId,
      apiKey: rotated.key,
      siteUrl: allowedSiteOrigin(request.nextUrl.origin),
    });
  }
  return res;
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
