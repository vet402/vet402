// ============================================================
// 支払いの頁を作る・取り消す・一覧する（POST /api/v1/payment-requests と /cancel と /list）。
// 登録は無く、受け取る財布の署名だけで決まる。署名は番号の元なので、答えにも記録にも出さない。
// ============================================================
import { NextResponse, type NextRequest } from "next/server";
import { sha256, toBytes, verifyMessage, type Hex } from "viem";
import { errorBody } from "@/lib/api/error-body";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import { readBodyCappedDetailed } from "@/lib/net/read-capped";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isUuid } from "@/lib/validation/uuid";
import { exactUsdc, usdcAtomic } from "./amount";
import { INVOICE_CHAINS } from "./chains";
import { invoicePagesEnabled } from "./config";
import { paymentRequestIdFromSignature, sellerIdFromPayTo } from "./create-ids";
import { cancelPaymentRequestMessage, listPaymentRequestsMessage, paymentRequestMessage } from "./create-message";
import {
  isForbiddenPayTo,
  isSecondsUtc,
  isStrictEcdsaSignature,
  normalizePayTo,
  PAYMENT_REQUEST_BODY_MAX_BYTES,
  PAYMENT_REQUEST_EXPIRES_MAX_MS,
  PAYMENT_REQUEST_EXPIRES_MIN_MS,
  PAYMENT_REQUEST_ISSUED_WINDOW_MS,
  PAYMENT_REQUEST_OPEN_CAP,
  validatePaymentRequestNote,
} from "./create-parse";
import {
  cancelOpenInvoiceSeller,
  countActivePaymentRequestsForSeller,
  getInvoice,
  insertOpenInvoice,
  listInvoicesForPayTo,
} from "./store";
import type { InvoiceRow } from "./types";
import { invoiceUrl } from "./x402-invoice";

type Db = NonNullable<ReturnType<typeof getDb>>;
export type PaymentRequestCreateDeps = { db?: Db; walletAccepted?: (payTo: string) => boolean };
type Headers = Record<string, string>;
type Signed = { body: Record<string, string>; issued: string; signature: Hex };

const json = (body: Record<string, unknown>, status: number, headers: Headers) =>
  NextResponse.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });
const bad = (headers: Headers, message: string) => json(errorBody({ error: "invalid_request", message }), 400, headers);
const notFound = (headers: Headers) =>
  json(errorBody({ error: "not_found", message: "No payment request with this id for this wallet." }), 404, headers);
const badSignature = (headers: Headers) =>
  json(errorBody({ error: "invalid_signature", message: "The signature does not match this wallet and these fields." }), 401, headers);

/** 3 つの口に共通の門: 旗 → 回数 → 本文の形（全部文字列）→ issued と署名の形 → DB。中の失敗は 503。 */
async function handle(
  request: NextRequest,
  deps: PaymentRequestCreateDeps,
  input: { bucket: string; perMinute: number; fields: readonly string[]; optional?: readonly string[] },
  run: (db: Db, signed: Signed, headers: Headers) => Promise<NextResponse>,
): Promise<NextResponse> {
  if (!invoicePagesEnabled()) return json(errorBody({ error: "not_found", message: "Not found." }), 404, {});
  const gate = await publicRateLimit(request, input.bucket, input.perMinute, 60_000);
  if (!gate.ok) return gate.response;
  const { headers } = gate;

  const read = await readBodyCappedDetailed(request, PAYMENT_REQUEST_BODY_MAX_BYTES + 1);
  if (read.error || read.bytes > PAYMENT_REQUEST_BODY_MAX_BYTES) {
    return json(errorBody({ error: "body_too_large", message: "The body can hold at most 8 KB of JSON." }), 413, headers);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return bad(headers, "The body must be JSON.");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return bad(headers, "The body must be a JSON object.");
  const required = [...input.fields, "issued", "signature"];
  const known = [...required, ...(input.optional ?? [])];
  const entries = Object.entries(raw);
  if (!entries.every(([k, v]) => known.includes(k) && typeof v === "string") || !required.every((k) => Object.hasOwn(raw, k))) {
    return bad(headers, `The body needs these fields as strings and no others: ${known.join(", ")}.`);
  }
  const body = Object.fromEntries(entries) as Record<string, string>;
  const { issued, signature } = body as { issued: string; signature: string };
  if (!isSecondsUtc(issued) || Math.abs(Date.now() - Date.parse(issued)) > PAYMENT_REQUEST_ISSUED_WINDOW_MS) {
    return bad(headers, "issued must be a UTC time within 10 minutes of now, for example 2027-01-02T03:04:05Z.");
  }
  if (!isStrictEcdsaSignature(signature)) {
    return bad(headers, "signature must be a 65-byte signature of the wallet, with low s and v 27 or 28.");
  }
  const unavailable = () =>
    json(errorBody({ error: "temporarily_unavailable", message: "Send the same request again in a few seconds." }), 503, {
      ...headers,
      "Retry-After": "5",
    });
  const db = deps.db ?? getDb();
  if (!db) return unavailable();
  try {
    return await run(db, { body, issued, signature }, headers);
  } catch (error) {
    logServerErrorSafe(input.bucket, error);
    return unavailable();
  }
}

/** 外を呼ばずに確かめる（契約の財布の署名は受けない）。 */
const signedBy = (wallet: string, signature: Hex, message: string) =>
  verifyMessage({ address: wallet as Hex, message, signature }).catch(() => false);

/** 期限を過ぎた open は expired と見せる（DB には書かない）。 */
const statusOf = (row: InvoiceRow) =>
  row.status === "open" && row.expiresAt.getTime() <= Date.now() ? "expired" : row.status;

const publicRow = (row: InvoiceRow) => ({
  id: row.id,
  url: invoiceUrl(row.id),
  offer_url: `${invoiceUrl(row.id)}/offer.json`,
  status: statusOf(row),
  network: row.network,
  pay_to: row.payTo,
  amount: exactUsdc(row.amountAtomic),
  amount_atomic: row.amountAtomic,
  expires_at: row.expiresAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
  ...(row.status === "paid" ? { paid_tx: row.paidTx, paid_payer: row.paidPayer } : {}),
});

export function handleCreatePaymentRequest(request: NextRequest, deps: PaymentRequestCreateDeps = {}): Promise<NextResponse> {
  const input = { bucket: "payment-request-create", perMinute: 20, fields: ["network", "pay_to", "amount", "expires_at", "note"] };
  return handle(request, deps, input, async (db, { body, issued, signature }, headers) => {
    const { network, expires_at: expires, note } = body as Record<"network" | "expires_at" | "note", string>;
    const chain = Object.hasOwn(INVOICE_CHAINS, network) ? INVOICE_CHAINS[network] : undefined;
    if (!chain) return bad(headers, `network must be one of ${Object.keys(INVOICE_CHAINS).join(", ")}.`);
    const payTo = normalizePayTo(body.pay_to!);
    if (!payTo || isForbiddenPayTo(network, payTo)) return bad(headers, "pay_to must be the 0x address of the wallet that signs.");
    const atomic = usdcAtomic(body.amount!);
    if (atomic === null) return bad(headers, "amount must be USDC above 0 and at most 100000, with at most 6 decimals, for example 12.50.");
    const badExpiry = () =>
      bad(headers, "expires_at must be a UTC time from 5 minutes to 90 days from now, for example 2027-01-02T03:04:05Z.");
    if (!isSecondsUtc(expires)) return badExpiry();
    if (!validatePaymentRequestNote(note)) {
      return bad(headers, "note can hold at most 2000 characters, and no control or text direction characters.");
    }
    const message = paymentRequestMessage({
      network,
      payTo,
      amountDisplay: exactUsdc(atomic),
      expiresAt: expires,
      noteSha256Hex: sha256(toBytes(note)).slice(2),
      issued,
    });
    if (!(await signedBy(payTo, signature, message))) return badSignature(headers);

    const id = paymentRequestIdFromSignature(signature);
    const existing = await getInvoice(db, id);
    if (existing) return json(publicRow(existing), 200, headers);
    // 新しく作る時だけの条件。同じ署名の送り直しは、作った後に時間や一覧が動いても同じ請求を返す。
    const left = Date.parse(expires) - Date.now();
    if (!(left >= PAYMENT_REQUEST_EXPIRES_MIN_MS && left <= PAYMENT_REQUEST_EXPIRES_MAX_MS)) return badExpiry();
    if (!(deps.walletAccepted ?? ((w) => payToFlagsOf([w]).length === 0))(payTo)) {
      return json(errorBody({ error: "wallet_not_accepted", message: "This wallet cannot create payment requests." }), 403, headers);
    }
    const sellerId = sellerIdFromPayTo(payTo);
    if ((await countActivePaymentRequestsForSeller(db, sellerId)) >= PAYMENT_REQUEST_OPEN_CAP) {
      const text = `This wallet already has ${PAYMENT_REQUEST_OPEN_CAP} open payment requests. Cancel one first.`;
      return json(errorBody({ error: "too_many_open_requests", message: text }), 409, headers);
    }
    const inserted = await insertOpenInvoice(db, {
      id,
      sellerId,
      network,
      asset: chain.usdc,
      payTo,
      amountAtomic: atomic.toString(),
      expiresAt: new Date(expires),
      merchantText: note,
    });
    return json(publicRow((await getInvoice(db, id))!), inserted ? 201 : 200, headers);
  });
}

export function handleCancelPaymentRequest(request: NextRequest, deps: PaymentRequestCreateDeps = {}): Promise<NextResponse> {
  const input = { bucket: "payment-request-cancel", perMinute: 30, fields: ["id"] };
  return handle(request, deps, input, async (db, { body, issued, signature }, headers) => {
    const id = body.id!;
    if (!isUuid(id)) return bad(headers, "id must be the uuid in the address of the payment request.");
    const row = await getInvoice(db, id);
    if (!row || !(await signedBy(row.payTo, signature, cancelPaymentRequestMessage({ id, issued })))) return notFound(headers);
    await cancelOpenInvoiceSeller(db, id);
    // 支払いが先に取っていれば取り消しは 0 行。だから、書いた後の状態で答える。
    const now = publicRow((await getInvoice(db, id))!);
    if (now.status === "cancelled" || now.status === "expired") return json(now, 200, headers);
    const text = now.status === "paid" ? "This payment request is paid." : "A payment for this request is being confirmed.";
    return json({ ...errorBody({ error: "cannot_cancel", message: text }), ...now }, 409, headers);
  });
}

export function handleListPaymentRequests(request: NextRequest, deps: PaymentRequestCreateDeps = {}): Promise<NextResponse> {
  const input = { bucket: "payment-request-list", perMinute: 30, fields: ["wallet"], optional: ["before"] };
  return handle(request, deps, input, async (db, { body, issued, signature }, headers) => {
    const wallet = normalizePayTo(body.wallet!);
    if (!wallet) return bad(headers, "wallet must be the 0x address of the wallet that signs.");
    if (body.before !== undefined && !isUuid(body.before)) return bad(headers, "before must be the id of the last request you have.");
    if (!(await signedBy(wallet, signature, listPaymentRequestsMessage({ wallet, issued })))) return badSignature(headers);
    return json({ requests: (await listInvoicesForPayTo(db, wallet, body.before)).map(publicRow) }, 200, headers);
  });
}
