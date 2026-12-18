import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { applyRateLimit, authenticateApiRequest, withRateLimitHeaders } from "@/lib/api/guard";
import { isValidAddress, parseAgentId } from "@/lib/chain/client";
import { billingPlanIdFromAuth, sellerChangeAlertsLimitFor, watchlistLimitFor } from "@/lib/billing/plans";
import { freeSellerWatchUpgradeBody } from "@/lib/billing/seller-watch-upgrade";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { addWatch, listWatchlist } from "@/lib/watchlist";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

const baseTypes = ["agent", "wallet"] as const;
const allTypes = ["agent", "wallet", "seller"] as const;

function watchlistCreateSchema() {
  return z.object({
    targetType: z.enum(paidChangeNotifyEnabled() ? allTypes : baseTypes),
    target: z.string().min(1).max(80),
    chainId: z.number().int().optional(),
  });
}

export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;
  try {
    return NextResponse.json({ watchlist: await listWatchlist(auth.ctx.apiKeyId) });
  } catch (error) {
    logServerErrorSafe("watchlist_list", error);
    return NextResponse.json({ error: "watchlist_unavailable" }, { status: 503 });
  }
}

async function handlePOST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;
  const limited = await applyRateLimit(auth.ctx, 1);
  if (!limited.ok) return limited.error;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const parsed = watchlistCreateSchema().safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request", details: parsed.error.flatten() }, { status: 400 });
  }
  const { targetType, target, chainId } = parsed.data;
  if (targetType === "wallet" && !isValidAddress(target)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }
  if (targetType === "agent" && parseAgentId(target) === null) {
    return NextResponse.json({ error: "invalid_agent_id" }, { status: 400 });
  }

  try {
    const plan = billingPlanIdFromAuth(auth.ctx.plan);
    const result = await addWatch({
      apiKeyId: auth.ctx.apiKeyId,
      ownerId: auth.ctx.ownerId,
      plan,
      targetType,
      target,
      chainId,
    });
    if ("error" in result) {
      if (result.error === "limit_reached") {
        return NextResponse.json(
          { error: "limit_reached", detail: targetType === "seller"
              ? `Max ${sellerChangeAlertsLimitFor(plan)} seller change alerts per key.`
              : `Max ${watchlistLimitFor(plan)} watches per key.` },
          { status: 409 },
        );
      }
      if (result.error === "plan_upgrade_required") {
        return NextResponse.json(
          targetType === "seller" && plan === "free" ? freeSellerWatchUpgradeBody() : { error: "plan_upgrade_required" },
          { status: 403 },
        );
      }
      if (result.error === "seller_self_watch") {
        return NextResponse.json({ error: "seller_self_watch" }, { status: 409 });
      }
      if (result.error === "seller_not_found") {
        return NextResponse.json({ error: "seller_not_found" }, { status: 404 });
      }
      if (result.error === "unsupported_target_type") {
        return NextResponse.json({ error: "invalid_request" }, { status: 400 });
      }
      // D-1=A（2026-12-12 オーナー決定）: 書く前と書いた後の失敗が同じ分岐に来るので返金しない
      return NextResponse.json({ error: "watchlist_unavailable" }, { status: 503 });
    }
    return withRateLimitHeaders(NextResponse.json({ ok: true, id: result.id }, { status: 201 }), limited.rateLimit);
  } catch (error) {
    logServerErrorSafe("watchlist_add", error);
    // D-1=A（2026-12-12 オーナー決定）: 書く前と書いた後の失敗が同じ分岐に来るので返金しない
    return NextResponse.json({ error: "watchlist_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:watchlist", handleGET);
export const POST = withKeyedUsage("rest:watchlist", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);