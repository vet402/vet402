import { randomBytes } from "node:crypto";
import { and, eq, getTableColumns, gt, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { paymentApprovalRequests } from "@/lib/db/schema";
import { encodePaymentHeader } from "@/lib/observatory/x402-payer";
import type { ChallengeAccept } from "@/lib/observatory/x402-payer";
import { APPROVAL_EXPIRY_MARGIN_SEC, APPROVAL_LATEST_VALID_BEFORE_SEC } from "./authorization-use";
import { APPROVAL_HEADER_TTL_MS, APPROVAL_TTL_MS } from "./constants";
import { purchaseKey } from "./purchase-key";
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

/** 渡した署名がチェーンで使えなくなるまで。これより前に承認した行は、もう一方の網の承認を止めない。 */
const APPROVAL_LIVE_MS = (APPROVAL_LATEST_VALID_BEFORE_SEC + APPROVAL_EXPIRY_MARGIN_SEC) * 1000;
const liveSince = (now: Date) => new Date(now.getTime() - APPROVAL_LIVE_MS).toISOString();

/** 別の網の承認のうち、同じ買い物（purchaseKey と method が同じ）の物。 */
export type OtherChainApproval = {
  /** 同じ財布が承認済みで、その署名がまだ使えうる。 */
  live: boolean;
  /** 読んだ候補のうち、別の買い物と確かめた行の id。listing_url は変わらないので、この答えは後でも同じ。 */
  differentIds: string[];
};

/** URL の host（port つき）。C の照合順で、小文字にするのは ASCII だけ。 */
const hostSql = (url: SQL) => sql`lower(substring(${url} from '^[^:]+:/*([^/?#]+)') COLLATE "C")`;
/** 書かれたまま比べてよい host か。国際化ドメイン・%xx・末尾の点・先頭が 0 の port などは、別の書き方で同じ host になる。 */
const plainHostSql = (url: SQL) =>
  sql`coalesce(${hostSql(url)} ~ '^([a-z0-9-]+[.])*[a-z][a-z0-9-]*(:[1-9][0-9]*)?$' AND ${hostSql(url)} !~ 'xn--', false)`;

/**
 * 別の網の、同じ買い物かもしれない行（o）。候補を絞るだけで、同じかは purchaseKey が決める。
 * まだ署名の無い依頼は、host が同じか、どちらかの host が書かれたまま比べられない物。
 */
const candidateSql = (mine: { url: SQL; method: SQL; network: SQL }, payer: string, since: string) => sql`(
  o.method = ${mine.method} AND o.network <> ${mine.network}
  AND ((o.status = 'approved' AND o.payer_address = ${payer.toLowerCase()} AND o.approved_at > ${since}::timestamptz)
    OR (o.status = 'pending' AND o.expires_at > ${since}::timestamptz
      AND (regexp_replace(${hostSql(sql`o.listing_url`)}, ':443$', '') = regexp_replace(${hostSql(mine.url)}, ':443$', '')
        OR NOT ${plainHostSql(sql`o.listing_url`)} OR NOT ${plainHostSql(mine.url)}))))`;

/** 行と、別の網の承認を、1回の読みで返す（Base の問い合わせの本数を増やさない）。 */
export async function getApprovalForPayer(db: Db, id: string, payer: string): Promise<{ row: ApprovalRow; otherChain: OtherChainApproval } | null> {
  const since = liveSince(new Date());
  type Candidate = { id: string; url: string; live: boolean };
  const mine = { url: sql.raw("payment_approval_requests.listing_url"), method: sql.raw("payment_approval_requests.method"), network: sql.raw("payment_approval_requests.network") };
  const rows = await db
    .select({
      ...getTableColumns(paymentApprovalRequests),
      candidates: sql<Candidate[] | string | null>`(
        SELECT json_agg(json_build_object('id', o.id, 'url', o.listing_url, 'live', o.status = 'approved'))
        FROM payment_approval_requests o WHERE ${candidateSql(mine, payer, since)})`,
    })
    .from(paymentApprovalRequests)
    .where(eq(paymentApprovalRequests.id, id))
    .limit(1);
  if (!rows[0]) return null;
  const { candidates, ...read } = rows[0];
  const row = await settleRow(db, id, read);
  if (!row) return null;
  // drizzle の postgres-js は json を文字のまま返し、neon-http は読んで返す。
  const all = typeof candidates === "string" ? (JSON.parse(candidates) as Candidate[]) : (candidates ?? []);
  const key = purchaseKey(row.listingUrl);
  const same = (c: Candidate) => purchaseKey(c.url) === key;
  return { row, otherChain: { live: all.some((c) => c.live && same(c)), differentIds: all.filter((c) => !same(c)).map((c) => c.id) } };
}

export async function getApprovalById(db: Db, id: string): Promise<ApprovalRow | null> {
  const rows = await db.select().from(paymentApprovalRequests).where(eq(paymentApprovalRequests.id, id)).limit(1);
  return settleRow(db, id, rows[0]);
}

/** 読んだ行に、期限切れとヘッダを消す時刻の決まりを当てる。 */
async function settleRow(db: Db, id: string, read: ApprovalRow | undefined): Promise<ApprovalRow | null> {
  let row = read;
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

/**
 * 同じ財布・同じ買い物の、別の網の承認が生きていない時だけ真になる条件。UPDATE の WHERE に入れる。
 * 本番の DB（neon-http）は1文ずつしか送れないので、同時押しもこの1文の中で止める: 両方の網の行を id の順に FOR UPDATE で錠にする。
 * 後から来た文は、待った後に錠を取った行の最新の値を読むので、先の承認が見える。
 * 錠を取る読みは CTE に置く。FROM の中の副問い合わせにすると、下の WHERE が錠の内側へ入り、まだ署名の無い行を錠にしなくなる（同時押しで2本とも通る）。
 * 承認済みの行は同じ財布の物だけを錠にする（ほかの人の行まで錠にすると、期限切れヘッダの掃除と行き詰まる）。
 * 同じ買い物かは SQL では決めない。読んだ時に別の買い物と確かめた行（differentIds）だけを外し、残りは同じかもしれない物として扱う。
 * 読んだ後に入った承認もここで止まるので、呼び手は読み直して、別の買い物だったらもう一度書く（handle-sign.ts）。
 * advisory lock では止まらない（文の見え方は、錠を待つ前に決まる。2026-12-30 実測で2本とも通った）。
 */
function noLiveApprovalOnOtherChain(id: string, purchase: ApprovalPurchase, payer: string, now: Date) {
  const since = liveSince(now);
  const mine = { url: sql`${purchase.listingUrl}::text`, method: sql`${purchase.method}`, network: sql`${purchase.network}` };
  return sql`NOT EXISTS (
    WITH s AS MATERIALIZED (
      SELECT o.id, o.status, o.payer_address FROM payment_approval_requests o
      WHERE o.id = ${id} OR (${candidateSql(mine, payer, since)}
        AND o.id NOT IN (SELECT jsonb_array_elements_text(${JSON.stringify(purchase.differentIds)}::jsonb)))
      ORDER BY o.id FOR UPDATE
    ) SELECT 1 FROM s WHERE s.id <> ${id} AND s.status = 'approved' AND s.payer_address = ${payer.toLowerCase()})`;
}

export type ApprovalPurchase = { listingUrl: string; method: string; network: string; /** 別の買い物と確かめた、別の網の行（getApprovalForPayer）。 */ differentIds: string[] };

export async function approveWithSignature(
  db: Db,
  id: string,
  payload: ApprovalSignPayload,
  purchase: ApprovalPurchase,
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
    resourceUrl: purchase.listingUrl,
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
      and(
        eq(paymentApprovalRequests.id, id),
        eq(paymentApprovalRequests.status, "pending"),
        gt(paymentApprovalRequests.expiresAt, now),
        noLiveApprovalOnOtherChain(id, purchase, payload.authorization.from, now),
      ),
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