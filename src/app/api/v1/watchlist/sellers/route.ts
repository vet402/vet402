import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { applyRateLimit, authenticateApiRequest, refundRateLimitUnits, withRateLimitHeaders } from "@/lib/api/guard";
import { billingPlanIdFromAuth } from "@/lib/billing/plans";
import { freeSellerWatchUpgradeBody } from "@/lib/billing/seller-watch-upgrade";
import { addSellerWatchesBulk, BULK_SELLER_WATCH_MAX } from "@/lib/watchlist";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

// POST /api/v1/watchlist/sellers — add many seller hosts to the change alerts in one call (P1).
// Same plan cap and checks as POST /api/v1/watchlist with targetType "seller". Each host draws one
// unit of the key's quota, like the single call.
const bodySchema = z.object({
  hosts: z.array(z.string().min(1).max(253)).min(1).max(BULK_SELLER_WATCH_MAX),
});

export const dynamic = "force-dynamic";

async function handlePOST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", detail: `Send {"hosts": [...]} with 1 to ${BULK_SELLER_WATCH_MAX} seller hosts.`, details: parsed.error.flatten() },
      { status: 400 },
    );
  }
  const limited = await applyRateLimit(auth.ctx, parsed.data.hosts.length);
  if (!limited.ok) return limited.error;

  try {
    const plan = billingPlanIdFromAuth(auth.ctx.plan);
    const r = await addSellerWatchesBulk({
      apiKeyId: auth.ctx.apiKeyId,
      ownerId: auth.ctx.ownerId,
      plan,
      targets: parsed.data.hosts,
    });
    if ("error" in r) {
      if (r.error === "plan_upgrade_required") {
        return NextResponse.json(plan === "free" ? freeSellerWatchUpgradeBody() : { error: "plan_upgrade_required" }, { status: 403 });
      }
      if (r.error === "unsupported_target_type") {
        return NextResponse.json({ error: "invalid_request" }, { status: 400 });
      }
      const notAttempted = (r.results ?? []).filter((x) => x.status === "not_attempted").length;
      if (notAttempted > 0) {
        void refundRateLimitUnits(auth.ctx, notAttempted, limited.rateLimit);
      }
      return NextResponse.json({ error: "watchlist_unavailable", results: r.results ?? [] }, { status: 503 });
    }
    const count = (s: string) => r.results.filter((x) => x.status === s).length;
    return withRateLimitHeaders(
      NextResponse.json({
        added: count("added"),
        already_watched: count("already_watched"),
        limit_reached: count("limit_reached"),
        seller_change_alerts: { used: r.used, limit: r.limit },
        ...(plan === "free" && count("limit_reached") > 0 ? { upgrade: freeSellerWatchUpgradeBody() } : {}),
        results: r.results,
      }),
      limited.rateLimit,
    );
  } catch (error) {
    logServerErrorSafe("watchlist_sellers_bulk", error);
    void refundRateLimitUnits(auth.ctx, parsed.data.hosts.length, limited.rateLimit);
    return NextResponse.json({ error: "watchlist_unavailable" }, { status: 503 });
  }
}

// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const POST = withKeyedUsage("rest:watchlist-sellers", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, PUT, PATCH, DELETE, OPTIONS, HEAD } = __disallowed;
