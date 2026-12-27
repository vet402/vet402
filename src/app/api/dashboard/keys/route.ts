import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createApiKey,
  ensureOwnerUserId,
  getApiKeyById,
  listApiKeysForOwner,
} from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { planEnforcedForKey, plansEnforcedForKeys } from "@/lib/billing/enforced-plan";
import { billingPlanIdFromAuth, sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { paidChangeNotifyEnabled } from "@/lib/observatory/paid-change-notify";
import { recordLimitRefKeyCreated } from "@/lib/keyless-daily/limit-ref";
import { scheduleKeyIssuanceMailForUser } from "@/lib/onboarding/key-issuance-mail";
import { allowedSiteOrigin } from "@/lib/site-url";

export async function GET(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const ownerId = await ensureOwnerUserId(auth.ctx.apiKeyId);
  const keys = await listApiKeysForOwner(auth.ctx.apiKeyId);
  const current = await getApiKeyById(auth.ctx.apiKeyId);
  const enforced = await plansEnforcedForKeys(ownerId, [
    ...keys.map((key) => key.plan),
    ...(current ? [current.plan] : []),
  ]);
  const shown = keys.map((key, i) => ({ ...key, plan: enforced[i] ?? "free" }));
  const currentPlan = current ? (enforced[keys.length] ?? "free") : null;

  return NextResponse.json({
    keys: shown,
    currentKeyId: auth.ctx.apiKeyId,
    key: current
      ? {
          id: current.id,
          name: current.name,
          plan: currentPlan,
          createdAt: current.createdAt,
          lastUsedAt: current.lastUsedAt,
          revokedAt: current.revokedAt,
        }
      : null,
  });
}

const createSchema = z.object({
  name: z.string().min(1).max(100).optional(),
});

export async function POST(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  const body = await request.json().catch(() => ({}));
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const userId = await ensureOwnerUserId(auth.ctx.apiKeyId);
  const current = await getApiKeyById(auth.ctx.apiKeyId);
  const plan = current ? await planEnforcedForKey(current.plan, current.userId ?? userId) : auth.ctx.plan;

  try {
    const created = await createApiKey({
      name: parsed.data.name ?? "Dashboard created",
      plan,
      userId,
    });

    // 2026-12-10: 鍵を作った直後の画面に見張りの枠を出す。売り手の見張りが本番で有効なとき（PAID_CHANGE_NOTIFY=1）だけ数を返す。
    // 2026-12-13: 日の上限の get_key_url（?ref=）から来た鍵の作成を数える。応答の後に走り、作成の応答は変えない。
    recordLimitRefKeyCreated((body as { ref?: unknown } | null)?.ref);
    const sellerWatchCap = paidChangeNotifyEnabled() ? sellerChangeAlertsLimitFor(billingPlanIdFromAuth(created.plan)) : null;
    const res = NextResponse.json({ ...created, sellerWatchCap }, { status: 201, headers: { "Cache-Control": "no-store" } });
    scheduleKeyIssuanceMailForUser({
      userId,
      apiKey: created.key,
      siteUrl: allowedSiteOrigin(request.nextUrl.origin),
    });
    return res;
  } catch (error) {
    if (error instanceof Error && error.message === "key_limit_reached") {
      return NextResponse.json({ error: "key_limit_reached" }, { status: 400 });
    }
    throw error;
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
