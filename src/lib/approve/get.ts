import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import { recordUrlOf } from "@/lib/mcp/text";
import { resolve } from "@/lib/resolve/lookup";
import { withDeadline } from "@/lib/util/deadline";
import {
  approvalAuthorizationKey,
  classifyApprovalAuthorization,
  readApprovalAuthorization,
  type AuthorizationReader,
} from "./authorization-use";
import { nextAfterGetApproval, type ApprovalNextFields, type ApprovalSituation } from "./next-action";
import { APPROVAL_HANDOUT_MIN_REMAINING_SEC } from "./constants";
import { verifySecretSha256 } from "./secrets";
import { clearExpiredApprovalHeaders, getApprovalById, takePaymentHeader, withholdPaymentHeader, type ApprovalRow } from "./store";

export type PaymentApprovalPublic = {
  id: string;
  status: "pending" | "approved" | "expired" | "rejected";
  listing_url: string;
  method: string;
  network: string;
  asset: string;
  amount: string;
  pay_to: string;
  expires_at: string | null;
  approved_at: string | null;
  payer_address: string | null;
  payment_header: { name: string; value: string } | null;
  after_pay: {
    check_payment_proof: string;
    check_after_payment: string;
    get_purchase_receipts: string;
  };
  /** 売り手の記録ページ（approved で token が合う時だけ引く。無い・読めない時は null）。 */
  record_url: string | null;
} & ApprovalNextFields;

const AFTER_PAY_DOCS = "https://vet402.com/docs/after-payment";
const RECEIPTS_DOCS = "https://vet402.com/docs/receipts";

const RECORD_URL_BUDGET_MS = 1_500;
const CHAIN_READ_BUDGET_MS = 6_000;

/** 試験で差し替える口（本番は既定のまま）。 */
export type GetApprovalIo = {
  clearExpired: (db: Db) => Promise<void>;
  getRow: (db: Db, id: string) => Promise<ApprovalRow | null>;
  takeHeader: (db: Db, id: string) => Promise<{ name: string; value: string } | null>;
  /** 残りの短いヘッダを渡せなくする。true は、まだ誰にも渡していなかったこと。 */
  withholdHeader: (db: Db, id: string) => Promise<boolean>;
  nowSec: () => number;
  recordUrl: (row: ApprovalRow) => Promise<string | null>;
  readAuthorization: AuthorizationReader;
};

const DEFAULT_IO: GetApprovalIo = {
  clearExpired: clearExpiredApprovalHeaders,
  getRow: getApprovalById,
  takeHeader: takePaymentHeader,
  withholdHeader: withholdPaymentHeader,
  nowSec: () => Math.floor(Date.now() / 1000),
  recordUrl: async (row) => {
    const method = row.method === "POST" ? "POST" : "GET";
    const found = await resolve(row.listingUrl, { method, network: row.network, skipDomainEndpointsOnResourceHit: true });
    return found.resource ? recordUrlOf(found.resource.observatory_id) : null;
  },
  readAuthorization: (input) => readApprovalAuthorization(input),
};

/** ヘッダの中の validBefore（v1 と v2 で同じ場所）。読めなければ null。 */
function headerValidBefore(value: string): number | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64").toString("utf8")) as { payload?: { authorization?: { validBefore?: unknown } } };
    const end = Number(parsed.payload?.authorization?.validBefore);
    return Number.isSafeInteger(end) && end > 0 ? end : null;
  } catch {
    return null;
  }
}

async function situationOf(
  row: ApprovalRow,
  tokenOk: boolean,
  header: "returned" | "withheld" | "gone",
  io: GetApprovalIo,
): Promise<ApprovalSituation> {
  if (row.status === "pending") return { kind: "pending" };
  if (row.status === "expired" || row.status === "rejected") {
    // approve は署名と payer と時刻を同じ更新で書く。どれか残っていれば「署名は無い」と言わない。
    const signed = row.approvedAt !== null || row.payerAddress !== null || row.paymentHeaderValue !== null;
    return signed ? { kind: "record_incomplete" } : { kind: "closed_unsigned", status: row.status };
  }
  if (!tokenOk) return { kind: "token_required" };
  if (header === "returned") return { kind: "header_returned" };
  if (header === "withheld") return { kind: "header_withheld" };
  const key = approvalAuthorizationKey(row);
  if (!key) return { kind: "record_incomplete" };
  const read = await withDeadline(
    io.readAuthorization({ payer: key.payer, nonce: key.nonce, chain: key.chain }),
    CHAIN_READ_BUDGET_MS,
    "approval_authorization",
  ).catch(() => null);
  return classifyApprovalAuthorization(row, read);
}

export async function getPaymentApproval(
  db: Db,
  id: string,
  retrievalToken?: string,
  overrides: Partial<GetApprovalIo> = {},
): Promise<PaymentApprovalPublic | "missing"> {
  const io: GetApprovalIo = { ...DEFAULT_IO, ...overrides };
  await io.clearExpired(db).catch(() => undefined);
  const row = await io.getRow(db, id);
  if (!row) return "missing";

  const tokenOk = Boolean(retrievalToken) && verifySecretSha256(retrievalToken ?? "", row.retrievalTokenSha256);
  // ヘッダは取り出した時点で DB から消える。遅いかもしれない読みは、その前に済ませる。
  const recordUrl =
    row.status === "approved" && tokenOk
      ? await withDeadline(io.recordUrl(row), RECORD_URL_BUDGET_MS, "approval_record_url").catch(() => null)
      : null;

  let header: { name: string; value: string } | null = null;
  let withheld = false;
  if (row.status === "approved" && row.paymentHeaderValue && tokenOk) {
    // 残りの短いヘッダは、払いに行っても売り手の決済の前に切れる。渡さず、渡せない形にしてから、作り直しを案内する。
    // withholdHeader が false なら、同時に来た別の呼び出しが先に渡している。その時は下でチェーンを読む（作り直しを勧めない）。
    const end = headerValidBefore(row.paymentHeaderValue);
    if (end !== null && end - io.nowSec() < APPROVAL_HANDOUT_MIN_REMAINING_SEC) withheld = await io.withholdHeader(db, id);
    else header = await io.takeHeader(db, id);
  }
  const situation = await situationOf(row, tokenOk, header ? "returned" : withheld ? "withheld" : "gone", io);

  return {
    id: row.id,
    status: row.status as PaymentApprovalPublic["status"],
    listing_url: row.listingUrl,
    method: row.method,
    network: row.network,
    asset: row.asset,
    amount: row.amount,
    pay_to: row.payTo,
    expires_at: row.expiresAt?.toISOString() ?? null,
    approved_at: row.approvedAt?.toISOString() ?? null,
    payer_address: row.payerAddress,
    payment_header: header,
    after_pay: {
      check_payment_proof: "After paying the seller with payment_header, call MCP check_payment_proof with payment_response or network and transaction.",
      check_after_payment: `For refund grounds and delivery counts, call MCP check_after_payment. See ${AFTER_PAY_DOCS}.`,
      get_purchase_receipts: `vet402 signed purchase receipts apply only to vet402's own test purchases, not yours. See ${RECEIPTS_DOCS}.`,
    },
    record_url: recordUrl,
    ...nextAfterGetApproval(row, situation),
  };
}
