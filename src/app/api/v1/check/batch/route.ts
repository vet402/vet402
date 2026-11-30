import { NextRequest } from "next/server";
import { authenticateApiRequest } from "@/lib/api/guard";
import { handleCheckBatch } from "@/lib/api/check-batch-handler";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { mcpDeps } from "@/lib/mcp/deps";
import { warmResponseSigningKey } from "@/lib/signing/response-signature";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

warmResponseSigningKey();

export async function POST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;
  const deps = mcpDeps();
  return handleCheckBatch(request, auth.ctx, deps);
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;