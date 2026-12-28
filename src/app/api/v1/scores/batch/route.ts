import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  applyRateLimit,
  authenticateApiRequest,
  refundRateLimitUnits,
  withRateLimitHeaders,
} from "@/lib/api/guard";
import { isValidAddress, parseAgentId } from "@/lib/chain/client";
import { persistScoreResult } from "@/lib/db/persistence";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { scoreAgentById } from "@/lib/scoring/engine";
import { mapWithConcurrency } from "@/lib/util/concurrency";
import { withScoreDeprecationBody, withScoreDeprecationHeaders } from "@/lib/api/score-deprecation";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";
import { errorBody } from "@/lib/api/error-body";

const BATCH_CONCURRENCY = 3;

const batchSchema = z.object({
  agents: z
    .array(
      z.object({
        agentId: z.string(),
        wallet: z.string().optional(),
      }),
    )
    .min(1)
    .max(25),
});

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handlePOST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  const body = await request.json().catch(() => null);
  const parsed = batchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(errorBody({ error: "invalid_request", message: 'The body must be JSON with agents, a list of 1 to 25 objects with agentId. Example: {"agents":[{"agentId":"42"}]}' }), { status: 400 });
  }

  const validItems: Array<{ agentId: string; wallet?: string; parsedId: bigint }> = [];
  const invalidResults: Array<{ agentId: string; error: string }> = [];

  for (const item of parsed.data.agents) {
    if (item.wallet && !isValidAddress(item.wallet)) {
      invalidResults.push({ agentId: item.agentId, error: "invalid_wallet_address" });
      continue;
    }

    const agentId = parseAgentId(item.agentId);
    if (agentId === null) {
      invalidResults.push({ agentId: item.agentId, error: "invalid_agent_id" });
      continue;
    }

    validItems.push({ agentId: item.agentId, wallet: item.wallet, parsedId: agentId });
  }

  if (validItems.length === 0) {
    return NextResponse.json({ results: invalidResults });
  }

  const limited = await applyRateLimit(auth.ctx, validItems.length);
  if (!limited.ok) return limited.error;

  const scored = await mapWithConcurrency(
    validItems,
    BATCH_CONCURRENCY,
    async (item) => {
      try {
        const score = await scoreAgentById(item.parsedId, {
          apiKeyId: auth.ctx.apiKeyId,
          verifyWallet: item.wallet,
        });

        void persistScoreResult(auth.ctx.apiKeyId, score).catch((error) =>
          logServerErrorSafe("persist_score", error),
        );
        return { ...score, do_not_use_for_payment: true as const };
      } catch {
        return { agentId: item.agentId, error: "scoring_unavailable" as const };
      }
    },
  );

  // 2026-08-15 (audit): the reservation above spent validItems.length units;
  // credit back one unit per item that never got an answer, mirroring the
  // single-item score routes.
  const failedCount = scored.filter(
    (r): r is { agentId: string; error: "scoring_unavailable" } =>
      typeof r === "object" && r !== null && "error" in r && r.error === "scoring_unavailable",
  ).length;
  if (failedCount > 0) {
    void refundRateLimitUnits(auth.ctx, failedCount, limited.rateLimit);
  }

  // 2026-09-29: 非推奨を応答そのものに載せる（値は変えない・score-deprecation.ts）。
  return withScoreDeprecationHeaders(
    withRateLimitHeaders(
      NextResponse.json(withScoreDeprecationBody({ results: [...invalidResults, ...scored] })),
      limited.rateLimit,
    ),
  );
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const POST = withKeyedUsage("rest:scores-batch", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
