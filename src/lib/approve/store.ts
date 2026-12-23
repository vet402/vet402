import { randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { paymentApprovalRequests } from "@/lib/db/schema";
import { encodePaymentHeader } from "@/lib/observatory/x402-payer";
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { APPROVAL_HEADER_TTL_MS, APPROVAL_TTL_MS } from "./constants";
import { newActionToken, newEip3009Nonce, newRetrievalToken } from "./secrets";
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
  const eip3009Nonce = row.eip3009Nonce ?? newEip3009Nonce();
  const retrievalTokenSha256 = row.retrievalTokenSha256 ?? newRetrievalToken().sha256Hex;
  await db
    .insert(paymentApprovalRequests)
    .values({ ...row, id, eip3009Nonce, retrievalTokenSha256, createdAt: new Date() });
  return id;
}

export function mintApprovalInsertSecrets(): {
  retrievalToken: string;
  retrievalTokenSha256: string;
  eip3009Nonce: `0x${string}`;
} {
  const { token, sha256Hex } = newRetrievalToken();
  return { retrievalToken: token, retrievalTokenSha256: sha256Hex, eip3009Nonce: newEip3009Nonce() };
}

/** Issue a fresh browser action token when the human opens the approve page. */
export async function issueApprovalActionToken(db: Db, id: string): Promise<string | null> {
  const row = await getApprovalById(db, id);
  if (!row || row.status !== "pending") return null;
  const { token, sha256Hex } = newActionToken();
  await db
    .update(paymentApprovalRequests)
    .set({ actionTokenSha256: sha256Hex })
    .where(and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.status, "pending")));
  return token;
}

export async function getApprovalById(db: Db, id: string): Promise<ApprovalRow | null> {
  const rows = await db.select().from(paymentApprovalRequests).where(eq(paymentApprovalRequests.id, id)).limit(1);
  let row = rows[0];
  if (!row) return null;
  let now = new Date();
  if (row.status === "pending" && row.expiresAt <= now) {
    const closed = await db
      .update(paymentApprovalRequests)
      .set({ status: "expired" })
      .where(and(eq(paymentApprovalRequests.id, id), eq(paymentApprovalRequests.status, "pending")))
      .returning({ id: paymentApprovalRequests.id });
    if (closed.length > 0) return { ...row, status: "expired" };
    // 読んだ後に、署名か却下が先に入った。古い行で「署名なしの期限切れ」と言うと二重払いの案内になるので、読み直す。
    const latest = await db.select().from(paymentApprovalRequests).where(eq(paymentApprovalRequests.id, id)).limit(1);
    row = latest[0];
    if (!row) return null;
    now = new Date();
  }
  // 読み直した行にも、ヘッダを消す時刻の決まりを同じように当てる。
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
    // 行の accepted は、売り手の 402 に書かれたままの accept（v2）。標準の売り手は自分の 402 と欄ごとに比べる。
    acceptedAsWritten: accepted,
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
      and(
        eq(paymentApprovalRequests.id, id),
        eq(paymentApprovalRequests.paymentHeaderValue, pick.value),
        isNotNull(paymentApprovalRequests.paymentHeaderName),
      ),
    )
    .returning({ id: paymentApprovalRequests.id });
  if (cleared.length === 0) return null;
  return { name: pick.name, value: pick.value };
}

/**
 * 残りの短いヘッダを、二度と渡せない形にする。名前だけを消し、値は掃除（10 分）まで残す。
 * 「値があって名前が無い」行は「一度も渡していない」の印になる（渡した行は両方とも消える）。
 * 渡す側（takePaymentHeader）も名前がある行だけを更新するので、同時に来ても、通るのはどちらか一方だけ。
 * true は、この署名が vet402 の外に出ていないこと。
 */
export async function withholdPaymentHeader(db: Db, id: string): Promise<boolean> {
  const held = await db
    .update(paymentApprovalRequests)
    .set({ paymentHeaderName: null })
    .where(and(eq(paymentApprovalRequests.id, id), isNotNull(paymentApprovalRequests.paymentHeaderValue)))
    .returning({ id: paymentApprovalRequests.id });
  return held.length > 0;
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