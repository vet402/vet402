import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  applyRateLimit,
  authenticateApiRequest,
  withRateLimitHeaders,
} from "@/lib/api/guard";
import { billingPlanIdFromAuth, sellerChangeAlertsLimitFor, webhookLimitFor } from "@/lib/billing/plans";
import { planUpgradeRequiredBody } from "@/lib/billing/seller-watch-upgrade";
import {
  createWebhook,
  isSafeWebhookUrl,
  isSellerChangeWebhookEvent,
  isWebhookEvent,
  listWebhookEvents,
  listWebhooks,
} from "@/lib/webhooks";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { paidNotifyBlockedForOwner } from "@/lib/observatory/seller-self-exclusion";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

/**
 * GET  /api/v1/webhooks — list this key's endpoints (secrets never returned).
 * POST /api/v1/webhooks — register one. The signing secret is returned ONCE
 *                         in this response, same contract as API keys.
 *
 * SSRF note: `url` is validated here AND at every delivery
 * (src/lib/webhooks.ts) — registration-time checks alone can be bypassed by
 * a DNS change between registration and delivery.
 */

// The cap follows the events on offer: 5 with PAID_CHANGE_NOTIFY off (as before), 8 with it on.
function createSchema() {
  return z.object({
    url: z.string().max(2048),
    events: z.array(z.string()).min(1).max(listWebhookEvents().length),
  });
}

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  try {
    const rows = await listWebhooks(auth.ctx.apiKeyId);
    return NextResponse.json({ webhooks: rows, events: listWebhookEvents() });
  } catch (error) {
    logServerErrorSafe("webhooks_list", error);
    return NextResponse.json({ error: "webhooks_unavailable" }, { status: 503 });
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
  const parsed = createSchema().safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { url, events } = parsed.data;
  if (!isSafeWebhookUrl(url)) {
    return NextResponse.json(
      {
        error: "invalid_webhook_url",
        detail: "URL must be https to a public host (no IPs in private ranges, no credentials).",
      },
      { status: 400 },
    );
  }
  const badEvent = events.find((e) => !isWebhookEvent(e));
  if (badEvent) {
    return NextResponse.json(
      { error: "unknown_event", detail: `"${badEvent}" — valid: ${listWebhookEvents().join(", ")}` },
      { status: 400 },
    );
  }

  const sellerEvents = events.filter(isSellerChangeWebhookEvent);
  if (sellerEvents.length > 0) {
    if (!paidChangeNotifyEnabled()) {
      return NextResponse.json({ error: "unknown_event", detail: "seller change events are not enabled" }, { status: 400 });
    }
    if (sellerChangeAlertsLimitFor(billingPlanIdFromAuth(auth.ctx.plan)) <= 0) {
      return NextResponse.json(planUpgradeRequiredBody(), { status: 403 });
    }
    if (auth.ctx.ownerId && (await paidNotifyBlockedForOwner(auth.ctx.ownerId))) {
      return NextResponse.json({ error: "seller_self_watch" }, { status: 409 });
    }
  }

  try {
    const plan = billingPlanIdFromAuth(auth.ctx.plan);
    const result = await createWebhook({
      apiKeyId: auth.ctx.apiKeyId,
      plan,
      url,
      events: events.filter(isWebhookEvent),
    });
    if ("error" in result) {
      if (result.error === "limit_reached") {
        const cap = webhookLimitFor(plan);
        return NextResponse.json(
          { error: "limit_reached", detail: `Max ${cap} webhooks per key.` },
          { status: 409 },
        );
      }
      // D-1=A（2026-12-12 オーナー決定）: 書く前と書いた後の失敗が同じ分岐に来るので返金しない
      return NextResponse.json({ error: "webhooks_unavailable" }, { status: 503 });
    }
    return withRateLimitHeaders(
      NextResponse.json(
        {
          id: result.id,
          url,
          events,
          // Shown once. We keep it to sign payloads; the caller keeps it to
          // verify them. Header format: Vouch-Signature: t=<unix>,v1=<hmac>.
          secret: result.secret,
        },
        { status: 201 },
      ),
      limited.rateLimit,
    );
  } catch (error) {
    logServerErrorSafe("webhooks_create", error);
    // D-1=A（2026-12-12 オーナー決定）: 書く前と書いた後の失敗が同じ分岐に来るので返金しない
    return NextResponse.json({ error: "webhooks_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:webhooks", handleGET);
export const POST = withKeyedUsage("rest:webhooks", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
