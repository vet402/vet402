import { randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { paymentApprovalRequests } from "@/lib/db/schema";
import { encodePaymentHeader } from "@/lib/observatory/x402-payer";
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { APPROVAL_HEADER_TTL_MS, APPROVAL_TTL_MS } from "./constants";
import type { ApprovalSignPayload } from "./verify-signature";

export type ApprovalStatus = "pending" | "approved" | "expired" | "rejected";

export type ApprovalRow = typeof paymentApprovalRequests.$inferSelect;

export function newApprovalId(): string {
  return randomBytes(18).toString("base64url");
}

type Db = NodePgDatabase<typeof schema>;

export async function insertApprovalRequest(
  db: Db,
  row: Omit<typeof paymentApprovalRequests.$inferInsert, "id" | "createdAt"> & { id?: string },
): Promise<string> {
  const id = row.id ?? newApprovalId();
  await db.insert(paymentApprovalRequests).values({ ...row, id, createdAt: new Date() });
  return id;
}

export async function getApprovalById(db: Db, id: string): Promise<ApprovalRow | null> {
  const rows = await db.select().from(paymentApprovalRequests).where(eq(paymentApprovalRequests.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const now = new Date();
  if (row.status === "pending" && row.expiresAt <= now) {
    await db
      .update(paymentApprovalRequests)
      .set({ status: "expired" })
      .where(and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.status, "pending")));
    return { ...row, status: "expired" };
  }
  if (row.status === "approved" && row.headerClearAt && row.headerClearAt <= now && row.paymentHeaderValue) {
    await db
      .update(paymentApprovalRequests)
      .set({ paymentHeaderName: null, paymentHeaderValue: null })
      .where(eq(paymentApprovalRequests.id, id));
    return { ...row, paymentHeaderName: null, paymentHeaderValue: null };
  }
  return row;
}

export async function rejectApproval(db: Db, id: string): Promise<"ok" | "gone"> {
  const now = new Date();
  const updated = await db
    .update(paymentApprovalRequests)
    .set({ status: "rejected", rejectedAt: now })
    .where(
      and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.status, "pending"), gt(paymentApprovalRequests.expiresAt, now)),
    )
    .returning({ id: paymentApprovalRequests.id });
  if (updated.length === 0) return "gone";
  return "ok";
}

export async function approveWithSignature(
  db: Db,
  id: string,
  payload: ApprovalSignPayload,
  listingUrl: string,
  accepted: ChallengeAccept,
  x402Version: 1 | 2,
  resource: Record<string, unknown> | null | undefined,
): Promise<"ok" | "gone"> {
  const encoded = encodePaymentHeader({
    x402Version,
    accept: accepted,
    payload: { signature: payload.signature, authorization: payload.authorization },
    resourceUrl: listingUrl,
    ...(resource ? { resource } : {}),
  });
  const now = new Date();
  const headerClearAt = new Date(now.getTime() + APPROVAL_HEADER_TTL_MS);
  const updated = await db
    .update(paymentApprovalRequests)
    .set({
      status: "approved",
      approvedAt: now,
      payerAddress: payload.authorization.from.toLowerCase(),
      paymentHeaderName: encoded.headerName,
      paymentHeaderValue: encoded.headerValue,
      headerClearAt,
    })
    .where(
      and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.status, "pending"), gt(paymentApprovalRequests.expiresAt, now)),
    )
    .returning({ id: paymentApprovalRequests.id });
  if (updated.length === 0) return "gone";
  return "ok";
}

export function expiresAtFrom(now: Date): Date {
  return new Date(now.getTime() + APPROVAL_TTL_MS);
}

/** 期限切れ header の掃除（best effort）。 */
/** 承認済み header を 1 回だけ返す（取得した行から消す）。 */
export async function takePaymentHeader(db: Db, id: string): Promise<{ name: string; value: string } | null> {
  const rows = await db
    .select({
      name: paymentApprovalRequests.paymentHeaderName,
      value: paymentApprovalRequests.paymentHeaderValue,
    })
    .from(paymentApprovalRequests)
    .where(and(eq(paymentApprovalRequests.id, id), isNotNull(paymentApprovalRequests.paymentHeaderValue)))
    .limit(1);
  const pick = rows[0];
  if (!pick?.name || !pick.value) return null;
  const cleared = await db
    .update(paymentApprovalRequests)
    .set({ paymentHeaderName: null, paymentHeaderValue: null })
    .where(
      and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.paymentHeaderValue, pick.value)),
    )
    .returning({ id: paymentApprovalRequests.id });
  if (cleared.length === 0) return null;
  return { name: pick.name, value: pick.value };
}

export async function clearExpiredApprovalHeaders(db: Db): Promise<void> {
  const now = new Date();
  await db
    .update(paymentApprovalRequests)
    .set({ paymentHeaderName: null, paymentHeaderValue: null })
    .where(
      and(
        eq(paymentApprovalRequests.status, "approved"),
        isNotNull(paymentApprovalRequests.paymentHeaderValue),
        lt(paymentApprovalRequests.headerClearAt, now),
      ),
    );
}