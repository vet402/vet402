import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { verifyEip3009Nonce, verifySecretSha256 } from "./secrets";
import { approveWithSignature, getApprovalById } from "./store";
import { parseApprovalSignBody, verifyApprovalSignature } from "./verify-signature";

export async function handleApprovalSign(
  db: Db,
  id: string,
  body: unknown,
): Promise<{ status: number; code: string }> {
  const parsed = parseApprovalSignBody(body);
  if (parsed === "invalid_body") return { status: 400, code: "invalid_body" };

  const row = await getApprovalById(db, id);
  if (!row) return { status: 404, code: "not_found" };
  if (row.status === "expired") return { status: 410, code: "expired" };
  if (row.status === "rejected") return { status: 409, code: "rejected" };
  if (row.status === "approved") return { status: 409, code: "already_approved" };
  if (row.status !== "pending") return { status: 409, code: "not_pending" };

  if (!verifySecretSha256(parsed.action_token, row.actionTokenSha256)) {
    return { status: 403, code: "forbidden" };
  }
  if (!verifyEip3009Nonce(parsed.authorization.nonce, row.eip3009Nonce)) {
    return { status: 400, code: "nonce_mismatch" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const ok = await verifyApprovalSignature(
    { network: row.network, asset: row.asset, amount: row.amount, payTo: row.payTo },
    parsed,
    nowSec,
  );
  if (!ok) return { status: 400, code: "signature_mismatch" };

  const accepted = row.accepted as ChallengeAccept;
  const resource = row.resource as Record<string, unknown> | null | undefined;
  const result = await approveWithSignature(
    db,
    id,
    parsed,
    row.listingUrl,
    accepted,
    row.x402Version as 1 | 2,
    resource,
  );
  if (result === "gone") return { status: 409, code: "not_pending" };
  return { status: 200, code: "approved" };
}