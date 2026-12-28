import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { consumeIpRateLimit, getClientIp } from "@/lib/api/ip-rate-limit";
import { authenticateDashboardLogin, authorizeDashboardRequest, clearDashboardSessionCookie } from "@/lib/dashboard/auth";
import { getApiKeyById } from "@/lib/db/api-keys";
import { deleteAccountForOwner } from "@/lib/db/account-deletion";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { errorBody } from "@/lib/api/error-body";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { ACCOUNT_DELETE_CONFIRM_PHRASE } from "@/lib/dashboard/account-deletion-phrase";

/**
 * DELETE /api/dashboard/account — 利用者が自分のアカウント（API キーとメールアドレス）を消す（2026-12-08）。
 *
 * 本人確認は 2 つ重ねる:
 *  1. ダッシュボードのセッション（API キーでログインした httpOnly クッキー）と、同じサイトからの Origin（CSRF）。
 *     /api/dashboard/keys/[id] の失効と同じ authorizeDashboardRequest。
 *  2. その場で入れ直した API キー。セッションと同じ持ち主の、失効していない鍵でなければ通さない。
 *     クッキーだけ盗まれても消せない。
 * 加えて、確認の文（confirm）を逐語で求める。メールのリンクや GET では何も消さない（DELETE だけ）。
 *
 * 何を消し、何を残すかは src/lib/db/account-deletion.ts。金が結び付いたアカウントは 409 billing_attached で
 * 何も消さずに返し、サポートへ回す（決済・返金の経路はここから触らない）。
 * Pro の USDC の支払いが確定していない間は 409 usdc_payment_in_progress で、同じく何も消さない。
 */
const bodySchema = z.object({
  apiKey: z.string().min(1).max(512),
  confirm: z.string(),
});

export async function DELETE(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  // 鍵の入れ直しを総当たりさせない。月の枠の 429（rate_limit_exceeded）と取り違えないよう、別の語で返す。
  const ip = getClientIp(request);
  const limited = await consumeIpRateLimit(`dash_account_delete:${ip}`, 5, 60 * 60_000);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: "too_many_attempts", retryAfter: limited.retryAfter },
      { status: 429 },
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  if (parsed.data.confirm.trim().toLowerCase() !== ACCOUNT_DELETE_CONFIRM_PHRASE) {
    return NextResponse.json({ error: "confirmation_required" }, { status: 400 });
  }

  try {
    const sessionKey = await getApiKeyById(auth.ctx.apiKeyId);
    const ownerId = sessionKey?.userId ?? null;
    if (!sessionKey || !ownerId) {
      return NextResponse.json({ error: "account_not_found" }, { status: 404 });
    }

    const proof = await authenticateDashboardLogin(parsed.data.apiKey.trim());
    const proofKey = proof ? await getApiKeyById(proof.apiKeyId) : null;
    if (!proofKey || proofKey.revokedAt || proofKey.userId !== ownerId) {
      return NextResponse.json({ error: "invalid_api_key" }, { status: 401 });
    }

    const result = await deleteAccountForOwner(ownerId);
    if (result.status === "billing_attached") {
      return NextResponse.json({ error: "billing_attached" }, { status: 409 });
    }
    if (result.status === "usdc_payment_in_progress") {
      return NextResponse.json(
        errorBody({ error: "usdc_payment_in_progress", message: dashboardErrorMessage("usdc_payment_in_progress") }),
        { status: 409 },
      );
    }
    if (result.status === "not_found") {
      return NextResponse.json({ error: "account_not_found" }, { status: 404 });
    }

    const response = NextResponse.json({
      ok: true,
      deleted: { keys: result.keys, accounts: result.accounts },
      detached: { usageRows: result.usageRowsDetached, queryLogs: result.queryLogsUnlinked },
    });
    return clearDashboardSessionCookie(response);
  } catch (error) {
    if (isMissingSchemaError(error)) {
      // 消す先の表が 1 つでも無い＝途中までしか消せない。1 文なので何も消えていない。閉じた側に倒す。
      logServerErrorSafe("dashboard.account_delete.schema_missing", error);
      return NextResponse.json({ error: "service_unavailable" }, { status: 503 });
    }
    logServerErrorSafe("dashboard.account_delete", error);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["DELETE"]);
export const { GET, HEAD, POST, PUT, PATCH, OPTIONS } = __disallowed;
