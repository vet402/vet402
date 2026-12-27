import { NextRequest, NextResponse } from "next/server";
import { assertProductionConfig } from "@/lib/config/env";
import { secureCompare } from "@/lib/util/secure-compare";
import { consumeIpRateLimit, getClientIp } from "@/lib/api/ip-rate-limit";
import { z } from "zod";
import { isValidAddress } from "@/lib/chain/client";
import { addCustomerListEntry, removeGlobalBlacklistEntry } from "@/lib/db/customer-lists";
import { invalidateScoreCacheForListChange } from "@/lib/scoring/cache-invalidation";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { recordAdminAction } from "@/lib/admin/admin-actions";

const bodySchema = z.object({
  wallet: z.string(),
  listType: z.enum(["blacklist"]),
  // vet402 2026-08-14 — a GLOBAL blacklist is public censorship, so it may not
  // be applied without a stated reason. The reason is published verbatim in the
  // operator-override transparency log (/operator-log). Non-blank, bounded.
  reason: z.string().trim().min(1).max(500),
  // 2026-12-08: 誰が操作したか（admin_actions.actor）。任意。無ければ "admin"。
  by: z.string().max(100).optional(),
});

// vet402 2026-08-14 (中-3A) — a global blacklist REMOVAL is also an operator act
// on the whole network, so it too requires a stated reason, published in the
// same transparency log as `blacklist_removed`. No listType: the only global
// list is the blacklist, and removal is unambiguous.
const removeBodySchema = z.object({
  wallet: z.string(),
  reason: z.string().trim().min(1).max(500),
  by: z.string().max(100).optional(),
});

function authorizeAdmin(request: NextRequest): boolean {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;

  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return false;

  const token = auth.slice("Bearer ".length).trim();
  return secureCompare(token, secret);
}

/**
 * Shared gate for every mutating verb: production-config trap, per-IP rate
 * limit, admin bearer auth. Returns a Response to short-circuit on failure, or
 * null to proceed.
 */
async function adminGate(request: NextRequest): Promise<NextResponse | null> {
  assertProductionConfig();

  const ip = getClientIp(request);
  const limited = await consumeIpRateLimit(`admin:${ip}`, 30, 60_000);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: "rate_limit_exceeded", retryAfter: limited.retryAfter },
      { status: 429 },
    );
  }

  if (!authorizeAdmin(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  return null;
}

export async function POST(request: NextRequest) {
  const gate = await adminGate(request);
  if (gate) return gate;

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success || !isValidAddress(parsed.data.wallet)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  let entry: Awaited<ReturnType<typeof addCustomerListEntry>>;
  try {
    entry = await addCustomerListEntry({
      apiKeyId: null,
      wallet: parsed.data.wallet,
      listType: "blacklist",
      global: true,
      reason: parsed.data.reason,
    });
  } catch (error) {
    logServerErrorSafe("admin.global_lists.add", error);
    // 登録だけ保存できていることがあるので、スコアのキャッシュはここでも掃除する。
    await invalidateScoreCacheForListChange(parsed.data.wallet).catch((e: unknown) =>
      logServerErrorSafe("admin.global_lists.invalidate", e),
    );
    return NextResponse.json(
      { error: "list_entry_not_saved", message: "The entry or its public log line was not saved. Send the same request again." },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

  await invalidateScoreCacheForListChange(parsed.data.wallet);

  // 2026-12-08: 追記だけの admin_actions に 1 行。公開の operator_overrides とは別の、運用者の操作記録。
  const adminActionLogged = await recordAdminAction({
    action: "global_blacklist.add",
    actor: parsed.data.by ?? "",
    target: parsed.data.wallet,
    detail: { reason: parsed.data.reason },
    request,
  });

  return NextResponse.json({ entry, admin_action_logged: adminActionLogged }, { status: 201 });
}

// vet402 2026-08-14 (中-3A) — withdraw a GLOBAL blacklist. The ToS's "an
// override may be withdrawn, and the withdrawal recorded" had no implementation;
// this is it. removeGlobalBlacklistEntry deletes the operator-wide rows and, only
// when one was actually removed, appends a reasoned `blacklist_removed` entry to
// the public operator-override log.
export async function DELETE(request: NextRequest) {
  const gate = await adminGate(request);
  if (gate) return gate;

  const body = await request.json().catch(() => null);
  const parsed = removeBodySchema.safeParse(body);
  if (!parsed.success || !isValidAddress(parsed.data.wallet)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const { removed } = await removeGlobalBlacklistEntry({
    wallet: parsed.data.wallet,
    reason: parsed.data.reason,
  });

  await invalidateScoreCacheForListChange(parsed.data.wallet);

  // 外した行が無ければ何も書いていないので、記録もしない。
  const adminActionLogged =
    removed
      ? await recordAdminAction({
          action: "global_blacklist.remove",
          actor: parsed.data.by ?? "",
          target: parsed.data.wallet,
          detail: { reason: parsed.data.reason },
          request,
        })
      : false;

  return NextResponse.json({ removed, admin_action_logged: adminActionLogged }, { status: 200 });
}
const __disallowed = exportDisallowedMethodHandlers(["POST", "DELETE"]);
export const { GET, HEAD, PUT, PATCH, OPTIONS } = __disallowed;
