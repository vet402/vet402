import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import { verifySecretSha256 } from "./secrets";
import { getApprovalById, rejectApproval } from "./store";
import { parseApprovalActionBody } from "./verify-signature";

export async function handleApprovalReject(
  db: Db,
  id: string,
  body: unknown,
): Promise<{ status: number; code: string }> {
  const parsed = parseApprovalActionBody(body);
  if (parsed === "invalid_body") return { status: 403, code: "forbidden" };

  const row = await getApprovalById(db, id);
  if (!row) return { status: 404, code: "not_found" };
  if (!verifySecretSha256(parsed.action_token, row.actionTokenSha256)) {
    return { status: 403, code: "forbidden" };
  }

  const result = await rejectApproval(db, id);
  if (result === "gone") return { status: 409, code: "not_pending" };
  return { status: 200, code: "rejected" };
}