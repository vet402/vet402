import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest } from "@/lib/api/guard";
import { deleteWebhook } from "@/lib/webhooks";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

/** DELETE /api/v1/webhooks/:id — remove an endpoint this key owns. */
// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  }

  try {
    const deleted = await deleteWebhook(auth.ctx.apiKeyId, id);
    if (!deleted) {
      // Not found and not-yours are indistinguishable on purpose.
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    logServerErrorSafe("webhooks_delete", error);
    return NextResponse.json({ error: "webhooks_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const DELETE = withKeyedUsage("rest:webhook-item", handleDELETE);

const __disallowed = exportDisallowedMethodHandlers(["DELETE"]);
export const { GET, HEAD, POST, PUT, PATCH, OPTIONS } = __disallowed;
