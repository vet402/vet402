// ============================================================
// purchase_receipt.v1 の発行と読み出し（2026-11-30 A-L4）。形と署名は purchase-receipt.ts。
//
// 発行（issuePurchaseReceipts）: PURCHASE_RECEIPTS_FROM 以降・直近 ISSUE_WINDOW_DAYS 日の L1 行のうち、
// 受領証を出す status の行について、今の値から状態の指紋を作り、最新の受領証の指紋と違えば新しい受領証を足す。
// 前の受領証がある行は supersedes にその receipt_sha256 を入れる。表は追記だけ。
//
// 表（scripts/sql/2026-12-01-purchase-receipts.sql）が無い DB では、発行は何もせず、読み出しは空を返す。
// 日次 root は受領証が無い日のバイト列を変えない（appendPurchaseReceiptLines）。
// 署名鍵（VET402_RESPONSE_SIGNING_KEY）が無いときは発行しない（署名の無い受領証を作らない）。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { isMissingSchemaError, isUniqueViolationError } from "@/lib/db/pg-errors";
import { utcDayStartOf } from "@/lib/db/utc-day";
import { rulesVersionAt } from "@/lib/decision/rules-version";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { deliveryOutcomeOf } from "@/lib/observatory/delivery-values";
import { asyncResultDeliveredPredicate } from "@/lib/observatory/delivery";
import { confirmedUnitsSql } from "@/lib/observatory/export-columns";
import { responseBytesSql, responseSha256Sql } from "@/lib/observatory/paid-response-fingerprint";
import { signBytesWithResponseKey } from "@/lib/signing/response-signature";
import {
  PURCHASE_RECEIPT_STATUSES,
  PURCHASE_RECEIPT_TYPE,
  PURCHASE_RECEIPTS_FROM,
  buildPurchaseReceiptBody,
  purchaseReceiptAnchorLine,
  purchaseReceiptSha256,
  purchaseReceiptSignedText,
  receiptStateSha256,
  type PurchaseReceiptBody,
  type PurchaseReceiptState,
  type ResponseBasis,
  type SignedPurchaseReceipt,
} from "@/lib/receipts/purchase-receipt";
import { jcsSerialize } from "@/lib/signing/jcs";

type AppDb = NonNullable<ReturnType<typeof getDb>>;
type Exec = Pick<AppDb, "execute">;

/** 状態の変化を見に行く窓。遅れて決済された行（recover-late）は数日後に status が変わる。 */
export const ISSUE_WINDOW_DAYS = 45;
/** 1 回に読む行数（頁）。1 回の実行で窓の全行を頁送りで読む（古い行で上限に当たり新しい行が残る形にしない）。 */
export const ISSUE_DEFAULT_LIMIT = 2000;
/** 1 回の実行で読む頁の上限（窓は 45 日・1 日数百行なので届かない。届いたら pages_capped で知らせる）。 */
export const ISSUE_MAX_PAGES = 50;
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 100;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

export type ReceiptSourceRow = {
  purchase_id: string;
  resource_key: string;
  method: string | null;
  network: string | null;
  asset: string | null;
  scheme: string | null;
  amount_units: string | null;
  amount_paid: string | null;
  pay_to: string | null;
  response_sha256: string | null;
  response_bytes: string | number | null;
  response_fingerprint: string | null;
  content_type_match: boolean | null;
  http_status_paid: number | string | null;
  status: string;
  payload_non_empty: boolean | null;
  /** 2026-12-08: asyncResultDeliveredPredicate（202 の結果を後で取りに行き届いた行）。古い行・試験の値には無い。 */
  async_result_delivered?: boolean | null;
  attempted_at: string;
  payer: string | null;
  tx_hash: string | null;
};

function intOrNull(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^[0-9]{1,12}$/.test(v)) return Number(v);
  return null;
}

function responseBasisOf(row: ReceiptSourceRow): ResponseBasis {
  if (row.response_sha256 !== null) return "full_body";
  if (row.response_fingerprint === "truncated") return "truncated";
  if (row.response_fingerprint === "partial") return "partial";
  return "not_read";
}

/** 1 行の今の値から受領証の状態を作る（純粋）。 */
export function receiptStateOfRow(row: ReceiptSourceRow): PurchaseReceiptState {
  const httpStatus = intOrNull(row.http_status_paid);
  const outcome = deliveryOutcomeOf({
    status: row.status,
    httpStatusPaid: httpStatus,
    payloadNonEmpty: row.payload_non_empty,
    asyncResultDelivered: row.async_result_delivered === true,
  });
  return {
    type: PURCHASE_RECEIPT_TYPE,
    purchase_id: row.purchase_id,
    resource_key: row.resource_key,
    method: row.method,
    network: row.network,
    asset: row.asset,
    scheme: row.scheme,
    amount_quoted: row.amount_units,
    amount_paid: row.amount_paid ?? "0",
    pay_to: row.pay_to,
    response_sha256: row.response_sha256,
    response_bytes: row.response_sha256 === null ? null : intOrNull(row.response_bytes),
    response_basis: responseBasisOf(row),
    content_type_match: row.content_type_match,
    http_status: httpStatus,
    outcome: row.status,
    delivery: outcome?.delivery ?? null,
    attempted_at: row.attempted_at,
    payer_ref: { kind: "address", value: row.payer },
    tx_ref: { kind: "tx", value: row.tx_hash },
  };
}

const STATUS_LIST_SQL = PURCHASE_RECEIPT_STATUSES.map((s) => `'${s}'`).join(", ");

function sourceSelectSql(): string {
  return `
    SELECT pu.id::text AS purchase_id,
           e.resource_key,
           e.method,
           pu.network,
           pu.asset,
           -- scheme は台帳の行に列が無い。署名した支払いの中身（公開の読み手は読まない列・tests/l1-purchase-evidence.pg.test.ts）
           -- からも取らない。v1 では null。L1 の書き手が行に scheme を残すようになったら埋める（その時は状態が変わり新しい受領証になる）。
           NULL::text AS scheme,
           pu.amount_units,
           (${confirmedUnitsSql("pu")}) AS amount_paid,
           pu.pay_to,
           (${responseSha256Sql("pu")}) AS response_sha256,
           (${responseBytesSql("pu")}) AS response_bytes,
           CASE WHEN jsonb_typeof(pu.raw_response_meta->'responseFingerprint') = 'string'
                THEN pu.raw_response_meta->>'responseFingerprint' END AS response_fingerprint,
           pu.content_type_match,
           pu.http_status_paid,
           pu.status,
           pu.payload_non_empty,
           -- 2026-12-08: 202 の結果を後で取りに行き届いたと確かめた行（isDelivered の asyncResultDelivered・state の l1.delivered と同じ）。
           (${asyncResultDeliveredPredicate("pu")}) AS async_result_delivered,
           to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS attempted_at,
           pu.payer,
           pu.tx_hash
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id`;
}

export type ReceiptSourceCursor = { attemptedAt: string; purchaseId: string };

export async function readReceiptSourceRows(
  db: Exec,
  opts: { now: Date; limit: number; after?: ReceiptSourceCursor | null },
): Promise<ReceiptSourceRow[]> {
  const windowStart = new Date(opts.now.getTime() - ISSUE_WINDOW_DAYS * 86_400_000);
  const from = new Date(Math.max(windowStart.getTime(), Date.parse(PURCHASE_RECEIPTS_FROM)));
  const afterCond = opts.after
    ? sql`AND (pu.attempted_at, pu.id) > (${opts.after.attemptedAt}::timestamptz, ${opts.after.purchaseId}::uuid)`
    : sql``;
  const raw = await db.execute(sql`
    ${sql.raw(sourceSelectSql())}
    WHERE pu.attempted_at >= ${from.toISOString()}::timestamptz
      AND pu.status IN (${sql.raw(STATUS_LIST_SQL)})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      ${afterCond}
    ORDER BY pu.attempted_at ASC, pu.id ASC
    LIMIT ${opts.limit}
  `);
  return rowsOf<ReceiptSourceRow>(raw);
}

type StoredRow = {
  receipt_sha256: string;
  purchase_id: string;
  state_sha256: string;
  issued_at: string;
  receipt_jcs: string;
  kid: string;
  sig: string;
  supersedes: string | null;
};

function storedColumns(alias: "" | "r" = ""): string {
  const p = alias ? `${alias}.` : "";
  return `${p}receipt_sha256, ${p}purchase_id::text AS purchase_id, ${p}state_sha256,
  to_char(${p}issued_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS issued_at,
  ${p}receipt_jcs, ${p}kid, ${p}sig, ${p}supersedes`;
}
const STORED_COLUMNS = storedColumns();

async function latestStoredFor(db: Exec, purchaseIds: readonly string[]): Promise<Map<string, StoredRow>> {
  const out = new Map<string, StoredRow>();
  if (purchaseIds.length === 0) return out;
  // 最新 = どの受領証からも supersedes で指されていない受領証（鎖の頭）。時刻の並びには頼らない。
  const raw = await db.execute(sql`
    SELECT ${sql.raw(storedColumns("r"))}
    FROM purchase_receipts r
    WHERE r.purchase_id IN (SELECT (jsonb_array_elements_text(${JSON.stringify(purchaseIds)}::jsonb))::uuid)
      AND NOT EXISTS (
        SELECT 1 FROM purchase_receipts n WHERE n.purchase_id = r.purchase_id AND n.supersedes = r.receipt_sha256
      )
  `);
  for (const r of rowsOf<StoredRow>(raw)) out.set(r.purchase_id, r);
  return out;
}

export type IssueResult = {
  status: "ok" | "missing_table" | "no_signing_key";
  scanned: number;
  issued: number;
  superseded: number;
  unchanged: number;
  raced: number;
  pages: number;
  pages_capped: boolean;
};

/** issued_at はミリ秒まで（表の to_char と同じ桁）。 */
function isoMillis(d: Date): string {
  return d.toISOString();
}

export async function issuePurchaseReceipts(
  db: Exec,
  opts: { now?: () => Date; limit?: number } = {},
): Promise<IssueResult> {
  const now = opts.now ?? (() => new Date());
  const result: IssueResult = {
    status: "ok", scanned: 0, issued: 0, superseded: 0, unchanged: 0, raced: 0, pages: 0, pages_capped: false,
  };
  // 鍵を先に確かめる（署名できないなら行を読まない）。
  if (signBytesWithResponseKey(Buffer.from(`${PURCHASE_RECEIPT_TYPE}.probe`, "utf8")) === null) {
    return { ...result, status: "no_signing_key" };
  }
  const pageSize = opts.limit ?? ISSUE_DEFAULT_LIMIT;
  const runAt = now();
  let after: ReceiptSourceCursor | null = null;
  for (let page = 0; ; page++) {
    if (page >= ISSUE_MAX_PAGES) {
      result.pages_capped = true;
      return result;
    }
    let rows: ReceiptSourceRow[];
    let latest: Map<string, StoredRow>;
    try {
      rows = await readReceiptSourceRows(db, { now: runAt, limit: pageSize, after });
      latest = await latestStoredFor(db, rows.map((r) => r.purchase_id));
    } catch (error) {
      if (isMissingSchemaError(error)) return { ...result, status: "missing_table" };
      throw error;
    }
    result.pages += 1;
    result.scanned += rows.length;
    const stop = await issueForRows(db, rows, latest, now, result);
    if (stop) return { ...result, status: stop };
    if (rows.length < pageSize) return result;
    const last = rows[rows.length - 1]!;
    after = { attemptedAt: last.attempted_at, purchaseId: last.purchase_id };
  }
}

async function issueForRows(
  db: Exec,
  rows: readonly ReceiptSourceRow[],
  latest: Map<string, StoredRow>,
  now: () => Date,
  result: IssueResult,
): Promise<"no_signing_key" | null> {
  for (const row of rows) {
    const state = receiptStateOfRow(row);
    const stateSha = receiptStateSha256(state);
    const prev = latest.get(row.purchase_id) ?? null;
    if (prev && prev.state_sha256 === stateSha) {
      result.unchanged += 1;
      continue;
    }
    const issued = now();
    const body = buildPurchaseReceiptBody(state, {
      issuedAt: isoMillis(issued),
      supersedes: prev?.receipt_sha256 ?? null,
      rulesVersion: rulesVersionAt(issued),
    });
    const signedText = purchaseReceiptSignedText(body);
    const signed = signBytesWithResponseKey(Buffer.from(signedText, "utf8"));
    if (!signed) return "no_signing_key";
    const receiptSha = purchaseReceiptSha256(body);
    try {
      await db.execute(sql`
        INSERT INTO purchase_receipts (receipt_sha256, purchase_id, state_sha256, issued_at, receipt_jcs, kid, sig, supersedes)
        VALUES (${receiptSha}, ${row.purchase_id}::uuid, ${stateSha}, ${body.issued_at}::timestamptz,
                ${jcsSerialize(body)}, ${signed.kid}, ${signed.sig}, ${body.supersedes})
      `);
    } catch (error) {
      // 同じ前の受領証を別の実行が先に継いだ（purchase_receipts_chain_uq）。次の実行で今の状態と比べ直す。
      if (isUniqueViolationError(error)) {
        result.raced += 1;
        continue;
      }
      throw error;
    }
    result.issued += 1;
    if (prev) result.superseded += 1;
  }
  return null;
}

export type PublishedPurchaseReceipt = SignedPurchaseReceipt & {
  anchor: { day: string; line: string; day_payload_url: string; anchors_url: string };
};

const SITE = "https://vet402.com";

export function publishedOf(r: StoredRow): PublishedPurchaseReceipt {
  const receipt = JSON.parse(r.receipt_jcs) as PurchaseReceiptBody;
  const day = r.issued_at.slice(0, 10);
  return {
    type: PURCHASE_RECEIPT_TYPE,
    receipt,
    receipt_sha256: r.receipt_sha256,
    signature: { alg: "ed25519", kid: r.kid, value: r.sig },
    anchor: {
      day,
      line: purchaseReceiptAnchorLine(r.receipt_sha256),
      day_payload_url: `${SITE}/api/v1/observatory/anchors/day?day=${day}`,
      anchors_url: `${SITE}/api/v1/observatory/anchors`,
    },
  };
}

async function readStored(db: Exec, query: ReturnType<typeof sql>): Promise<StoredRow[] | "missing_table"> {
  try {
    return rowsOf<StoredRow>(await db.execute(query));
  } catch (error) {
    if (isMissingSchemaError(error)) return "missing_table";
    throw error;
  }
}

export function parseReceiptListLimit(raw: string | null): number | "invalid" {
  if (raw === null) return LIST_DEFAULT_LIMIT;
  if (!/^[0-9]{1,3}$/.test(raw)) return "invalid";
  const n = Number(raw);
  return n >= 1 && n <= LIST_MAX_LIMIT ? n : "invalid";
}

/** url（https の URL か resource_key）の受領証、新しい順。 */
export async function listPurchaseReceiptsByUrl(
  db: Exec,
  url: string,
  limit: number,
): Promise<PublishedPurchaseReceipt[] | "missing_table"> {
  const key = normalizeResourceKey(url);
  const rows = await readStored(
    db,
    sql`
      SELECT ${sql.raw(storedColumns("r"))}
      FROM purchase_receipts r
      JOIN x402_l1_purchases pu ON pu.id = r.purchase_id
      JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE e.resource_key = ${key}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      ORDER BY r.issued_at DESC, r.receipt_sha256 DESC
      LIMIT ${limit}
    `,
  );
  return rows === "missing_table" ? rows : rows.map(publishedOf);
}

/** 1 つの購入の受領証すべて、新しい順（先頭が今の状態）。 */
export async function listPurchaseReceiptsByPurchase(
  db: Exec,
  purchaseId: string,
): Promise<PublishedPurchaseReceipt[] | "missing_table" | "invalid"> {
  if (!UUID_RE.test(purchaseId)) return "invalid";
  const rows = await readStored(
    db,
    sql`
      SELECT ${sql.raw(storedColumns("r"))}
      FROM purchase_receipts r
      JOIN x402_l1_purchases pu ON pu.id = r.purchase_id
      WHERE r.purchase_id = ${purchaseId}::uuid
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      ORDER BY r.issued_at DESC, r.receipt_sha256 DESC
      LIMIT 200
    `,
  );
  return rows === "missing_table" ? rows : chainOrder(rows).map(publishedOf);
}

/** 鎖の頭（今の状態）から supersedes をたどった順。たどれない行（あり得ないが）は後ろに時刻の新しい順で付ける。 */
export function chainOrder(rows: readonly StoredRow[]): StoredRow[] {
  const bySha = new Map(rows.map((r) => [r.receipt_sha256, r]));
  const pointed = new Set(rows.map((r) => r.supersedes).filter((s): s is string => s !== null));
  const heads = rows
    .filter((r) => !pointed.has(r.receipt_sha256))
    .sort((a, b) => a.receipt_sha256.localeCompare(b.receipt_sha256));
  const out: StoredRow[] = [];
  const seen = new Set<string>();
  let cur: StoredRow | undefined = heads[0];
  while (cur && !seen.has(cur.receipt_sha256)) {
    out.push(cur);
    seen.add(cur.receipt_sha256);
    cur = cur.supersedes ? bySha.get(cur.supersedes) : undefined;
  }
  const rest = rows
    .filter((r) => !seen.has(r.receipt_sha256))
    .sort(
      (a, b) =>
        (a.issued_at === b.issued_at ? 0 : a.issued_at < b.issued_at ? 1 : -1) ||
        a.receipt_sha256.localeCompare(b.receipt_sha256),
    );
  return [...out, ...rest];
}

/** その UTC 日に issued_at がある受領証（receipt_sha256 の昇順。日次 root の行と同じ並び）。 */
export async function listPurchaseReceiptsIssuedOnDay(
  db: Exec,
  day: string,
): Promise<PublishedPurchaseReceipt[] | "missing_table"> {
  if (!DAY_RE.test(day)) throw new Error(`listPurchaseReceiptsIssuedOnDay: not YYYY-MM-DD: ${day}`);
  const rows = await readStored(
    db,
    sql`
      SELECT ${sql.raw(STORED_COLUMNS)} FROM purchase_receipts
      WHERE issued_at >= ${utcDayStartOf(day)} AND issued_at < ${utcDayStartOf(day)} + interval '1 day'
      ORDER BY receipt_sha256 ASC
    `,
  );
  return rows === "missing_table" ? rows : rows.map(publishedOf);
}

/** 日次 root に足す receipt_sha256。表が無ければ空（受領証を出す前と同じバイト列になる）。 */
export async function purchaseReceiptShasIssuedOnDay(db: Exec, day: string): Promise<string[]> {
  if (!DAY_RE.test(day)) throw new Error(`purchaseReceiptShasIssuedOnDay: not YYYY-MM-DD: ${day}`);
  const rows = await readStored(
    db,
    sql`
      SELECT receipt_sha256 FROM purchase_receipts
      WHERE issued_at >= ${utcDayStartOf(day)} AND issued_at < ${utcDayStartOf(day)} + interval '1 day'
      ORDER BY receipt_sha256 ASC
    `,
  );
  if (rows === "missing_table") return [];
  return rows.map((r) => r.receipt_sha256);
}
