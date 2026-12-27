import { NextRequest } from "next/server";
import { authenticateApiRequest } from "@/lib/api/guard";
import { handleCheckBatch } from "@/lib/api/check-batch-handler";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { mcpDeps } from "@/lib/mcp/deps";
import { warmResponseSigningKey } from "@/lib/signing/response-signature";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

warmResponseSigningKey();

async function handlePOST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;
  const deps = {
    ...mcpDeps(),
    apiKeyId: auth.ctx.apiKeyId,
    manualListSession: new ManualListLookupSession(),
  };
  return handleCheckBatch(request, auth.ctx, deps);
}

// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const POST = withKeyedUsage("rest:check-batch", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;