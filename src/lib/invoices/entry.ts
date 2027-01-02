// ============================================================
// 請求の入口: GET /inv/{id}（頁と 402 と支払い）と offer.json。
// 支払いの順は 1 本だけ: 検査 → verify → 認可を記録 → 請求を取る → 貸し出し → 送信の印 → settle → チェーンで確かめる。
// paid にするのも open に戻すのも resolveInvoicePayment（見回りと同じ決め方）だけで、facilitator の返事では決めない。
// ============================================================
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getAddress, verifyTypedData, type Hex } from "viem";
import { errorBody } from "@/lib/api/error-body";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { CDP_PRE_BROADCAST_REASONS, classifyCdpSettle, logSafeReason } from "@/lib/payments/core/cdp-port";
import { authHash, authorizationKey, type AuthorizationKey, type Eip3009Authorization } from "@/lib/payments/core/identity";
import type { PaymentRow } from "@/lib/payments/core/store";
import { createPgPaymentStore } from "@/lib/payments/core/store-pg";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isUuid } from "@/lib/validation/uuid";
import { BadPayment, b64json, parsePaymentShape, type BasePaymentPayload, type BaseUsdcPaymentRequirements } from "@/lib/x402/base-usdc";
import { cdpConfigured, settlePayment, verifyPayment, type SettleOutcome } from "@/lib/x402/cdp-facilitator";
import { exactUsdc } from "./amount";
import { createInvoiceChainReader } from "./chain-reader";
import { INVOICE_CHAINS } from "./chains";
import { claimInvoiceAuthorization } from "./claim";
import {
  INVOICE_ANSWER_BY_MS,
  INVOICE_CONFIRM_WAIT_MS,
  INVOICE_MIN_VALIDITY_SECONDS,
  INVOICE_PAYMENT_HEADER_MAX_CHARS,
  INVOICE_SETTLE_START_BY_MS,
  invoicePagesEnabled,
} from "./config";
import { signedOfferJson } from "./offer-sign";
import { invoiceNotFoundHtml, invoicePageHtml } from "./page-html";
import {
  cancelOpenInvoiceWhenSellerBlocked,
  expireOpenInvoice,
  getInvoice,
  insertReceivedInvoiceAuth,
  recordInvoiceSettleResponse,
  takeInvoice,
} from "./store";
import { resolveInvoicePayment } from "./sweep";
import { paymentKeyOf, type InvoiceChainReader, type InvoiceRow } from "./types";
import { invoiceExpiredAt, signatureWindowOk } from "./validate";
import { invoicePaymentRequiredHeader, invoiceRequirements, invoiceUrl } from "./x402-invoice";

type Db = NonNullable<ReturnType<typeof getDb>>;

/** 試験が差し替える物。本番は全部既定。 */
export type InvoiceEntryDeps = {
  db?: Db;
  readChain?: InvoiceChainReader;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  isBlocked?: (wallet: string) => boolean;
  facilitatorReady?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
};

/** 払い手に返す 1 行。charged が false なのは、この署名で vet402 が何も送っていないと言い切れる時だけ。 */
type Charged = true | false | "unknown";

const EXPOSE = "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status, Retry-After";
const headersOf = (extra: Record<string, string>) => ({
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Access-Control-Expose-Headers": EXPOSE,
  ...extra,
});
const html = (body: string, status: number, extra: Record<string, string> = {}) =>
  new NextResponse(body, { status, headers: headersOf({ "Content-Type": "text/html; charset=utf-8", ...extra }) });
const json = (body: Record<string, unknown>, status: number, extra: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: headersOf(extra) });

const unavailable = (charged?: Charged) =>
  json(
    errorBody({
      error: "temporarily_unavailable",
      ...(charged === undefined ? {} : { charged }),
      message:
        charged === undefined
          ? "Try again in a few seconds."
          : "Send the same PAYMENT-SIGNATURE again in a few seconds. Do not sign a new payment.",
    }),
    503,
    { "Retry-After": "5" },
  );

const isBlockedByDefault = (wallet: string) => payToFlagsOf([wallet]).length > 0;

function keyOfBound(bound: string): AuthorizationKey {
  const [nonce, payer, ...network] = bound.split(":").reverse();
  return { network: network.reverse().join(":"), payer: payer!, nonce: nonce! };
}

export async function handleInvoiceOffer(request: NextRequest, id: string, deps: InvoiceEntryDeps = {}): Promise<Response> {
  if (!invoicePagesEnabled() || !isUuid(id)) return json(errorBody({ error: "not_found", message: "There is no payment request at this address." }), 404);
  const gate = await publicRateLimit(request, "invoice-offer", 120, 60_000);
  if (!gate.ok) return gate.response;
  const db = deps.db ?? getDb();
  if (!db) return unavailable();
  try {
    const found = await getInvoice(db, id);
    if (!found || found.status === "draft") return json(errorBody({ error: "not_found", message: "There is no payment request at this address." }), 404);
    // 条件に署名するのは、頁と同じ見方で今も払える請求だけ
    const row = await closeIfOver({ db, isBlocked: deps.isBlocked ?? isBlockedByDefault }, found);
    if (row.status === "paid") return json(errorBody({ error: "already_paid", message: "This request was paid." }), 409);
    if (row.status === "settling") {
      return json(errorBody({ error: "another_payment_in_progress", message: "A payment for this request is being confirmed." }), 409);
    }
    if (row.status !== "open") return json(errorBody({ error: `request_${row.status}`, message: OVER }), 410);
    const offer = signedOfferJson(row, invoiceUrl(id));
    return offer ? json(offer, 200) : unavailable();
  } catch (err) {
    logServerErrorSafe("invoice_offer", err);
    return unavailable();
  }
}

/** pay: false（HEAD）では、支払いのヘッダがあっても支払わない。答えには必ず本文が要る。 */
export async function handleInvoice(
  request: NextRequest,
  id: string,
  deps: InvoiceEntryDeps = {},
  pay = true,
): Promise<Response> {
  if (!invoicePagesEnabled() || !isUuid(id)) return html(invoiceNotFoundHtml(), 404);
  const startedAt = Date.now();
  const header = pay ? request.headers.get("PAYMENT-SIGNATURE") : null;
  const gate = await publicRateLimit(request, header ? "invoice-pay" : "invoice-view", header ? 60 : 120, 60_000);
  if (!gate.ok) return gate.response;
  const db = deps.db ?? getDb();
  if (!db) return unavailable(header ? "unknown" : undefined);
  const entry: Entry = {
    db,
    readChain: deps.readChain ?? createInvoiceChainReader(),
    isBlocked: deps.isBlocked ?? isBlockedByDefault,
    verify: deps.verifyPayment ?? verifyPayment,
    settle: deps.settlePayment ?? settlePayment,
    facilitatorReady: deps.facilitatorReady ?? cdpConfigured,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    startedAt,
  };
  try {
    const row = await getInvoice(db, id);
    if (!row || row.status === "draft") return html(invoiceNotFoundHtml(), 404);
    return header ? await payInvoice(entry, row, header) : await viewInvoice(entry, row);
  } catch (err) {
    logServerErrorSafe(header ? "invoice_pay" : "invoice_view", err);
    return unavailable(header ? "unknown" : undefined);
  }
}

type Entry = {
  db: Db;
  readChain: InvoiceChainReader;
  isBlocked: (wallet: string) => boolean;
  verify: typeof verifyPayment;
  settle: typeof settlePayment;
  facilitatorReady: () => boolean;
  sleep: (ms: number) => Promise<void>;
  startedAt: number;
};

const reload = async (e: Pick<Entry, "db">, row: InvoiceRow) => (await getInvoice(e.db, row.id)) ?? row;
const resolve = (e: Entry, key: AuthorizationKey, minGapSec = 0) =>
  resolveInvoicePayment(e.db, key, e.readChain, e.isBlocked, minGapSec).catch((err) =>
    logServerErrorSafe("invoice_resolve", err),
  );

/** 開いている請求が、今も支払いを受けられるか。受けられなければ、その状態を書いてから新しい行を返す。 */
async function closeIfOver(e: Pick<Entry, "db" | "isBlocked">, row: InvoiceRow): Promise<InvoiceRow> {
  if (row.status !== "open") return row;
  if (e.isBlocked(row.payTo)) {
    await cancelOpenInvoiceWhenSellerBlocked(e.db, row.id);
    return reload(e, row);
  }
  if (invoiceExpiredAt(row.expiresAt, new Date())) {
    await expireOpenInvoice(e.db, row.id);
    return reload(e, row);
  }
  return row;
}

async function viewInvoice(e: Entry, first: InvoiceRow): Promise<Response> {
  let row = first;
  if (row.status === "settling" && row.boundPaymentKey) {
    await resolve(e, keyOfBound(row.boundPaymentKey), 5);
    row = await reload(e, row);
  }
  row = await closeIfOver(e, row);
  if (row.status === "open") {
    const accept = invoiceRequirements(row, new Date());
    if (!accept) return html(invoicePageHtml({ ...row, status: "expired" }), 410);
    return html(invoicePageHtml(row), 402, { "PAYMENT-REQUIRED": invoicePaymentRequiredHeader(row, accept) });
  }
  return html(invoicePageHtml(row), row.status === "paid" ? 200 : row.status === "settling" ? 409 : 410);
}

const OVER = "This request no longer takes a payment. Ask the seller for a new one.";

/** 支払わずに断る。請求が開いていれば、次の署名に要る条件も付ける。 */
function refuse(row: InvoiceRow, error: string, message: string, charged: Charged = false): Response {
  const accept = row.status === "open" && charged === false ? invoiceRequirements(row, new Date()) : null;
  return accept
    ? json(errorBody({ error, charged, message }), 402, { "PAYMENT-REQUIRED": invoicePaymentRequiredHeader(row, accept, error) })
    : json(errorBody({ error, charged, message }), row.status === "expired" || row.status === "cancelled" ? 410 : 409);
}

const PROCESSING =
  "This payment is being confirmed. Send the same PAYMENT-SIGNATURE again to read the result, also after it expires. Do not sign a new payment.";

const VERIFY_REFUSAL =
  "The payment check refused this signature. Nothing was sent.";

/** facilitator が放送前に残高不足と言った時だけ、請求と同じ見せ方で額と網を入れる（残高そのものは書かない）。 */
function verifyRefusalMessage(row: InvoiceRow, reason: string): string {
  if (!/insufficient_(funds|balance)/i.test(reason)) return VERIFY_REFUSAL;
  const network = INVOICE_CHAINS[row.network]?.label ?? row.network;
  const amount = exactUsdc(row.amountAtomic);
  return `This wallet does not hold enough USDC on ${network}. The payment needs ${amount} USDC. Nothing was sent. Add funds or use another wallet, then pay again.`;
}

/** この署名について、台帳の今の状態から答える。existing はこの署名の認可の行（まだ無ければ null）。 */
function answerFromLedger(row: InvoiceRow, key: AuthorizationKey, existing: PaymentRow | null): Response {
  const mine = row.boundPaymentKey === paymentKeyOf(key);
  if (row.status === "paid" && mine) {
    const receipt = { success: true, transaction: row.paidTx, network: row.network, payer: row.paidPayer, amount: row.amountAtomic };
    return html(invoicePageHtml(row), 200, { "PAYMENT-RESPONSE": b64json(receipt), "X-Payment-Status": "settled" });
  }
  // 送っていない（received）か、チェーンが「使われないまま期限が過ぎた」と示した時だけ、払っていないと言う。
  const charged: Charged =
    existing === null || existing.state === "received" || existing.failureReason === "expired_unused" ? false : "unknown";
  if (row.status === "settling" && mine) {
    return json(errorBody({ error: "payment_processing", charged: "unknown", message: PROCESSING }), 202, {
      "Retry-After": "3",
      "X-Payment-Status": "unknown",
    });
  }
  if (row.status === "paid") return refuse(row, "already_paid", "This request was paid by another payment.", charged);
  if (row.status === "settling") {
    return refuse(row, "another_payment_in_progress", "Another payment for this request is being confirmed.", charged);
  }
  if (row.status === "open") {
    return charged === false
      ? refuse(row, "signature_no_longer_valid", "This signature was not used and can no longer pay. Sign a new payment.")
      : refuse(row, "signature_already_used", "This signature was used for another transfer. Check your wallet before you pay again.", charged);
  }
  return refuse(row, `request_${row.status}`, OVER, charged);
}

/** USDC の EIP-3009 の署名。契約の財布の署名は受けない。 */
async function signedByPayer(network: string, auth: Eip3009Authorization, signature: unknown): Promise<boolean> {
  const chain = INVOICE_CHAINS[network]!;
  try {
    return await verifyTypedData({
      address: getAddress(auth.from),
      domain: { name: chain.usdcName, version: "2", chainId: chain.chainId, verifyingContract: chain.usdc as Hex },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization",
      message: {
        from: getAddress(auth.from),
        to: getAddress(auth.to),
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce as Hex,
      },
      signature: signature as Hex,
    });
  } catch {
    return false;
  }
}

async function payInvoice(e: Entry, first: InvoiceRow, header: string): Promise<Response> {
  let row = first;
  if (header.length > INVOICE_PAYMENT_HEADER_MAX_CHARS) return refuse(row, "payment_header_too_large", "The PAYMENT-SIGNATURE header is too large.");
  const chain = INVOICE_CHAINS[row.network];
  if (!chain) return unavailable(false);
  // 期限は見ない形だけの検査。払い終えた署名の再送は、期限の後でも行を読む。
  const terms: BaseUsdcPaymentRequirements = {
    scheme: "exact",
    network: row.network,
    amount: row.amountAtomic,
    asset: row.asset,
    payTo: row.payTo,
    maxTimeoutSeconds: 0,
    extra: { name: chain.usdcName, version: "2" },
  };
  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentShape(header, terms);
  } catch (err) {
    if (!(err instanceof BadPayment)) throw err;
    row = await closeIfOver(e, row);
    return refuse(row, err.reason, "The payment does not match this request. Nothing was sent.");
  }
  const auth = payment.payload.authorization as Eip3009Authorization;
  const key = authorizationKey(row.network, auth);
  const hash = authHash(auth);
  const store = createPgPaymentStore(e.db);

  const readMine = async (): Promise<PaymentRow | null | Response> => {
    const found = await store.get(key);
    if (found && (found.authHash !== hash || (found.bindingKind as string) !== "invoice" || found.bindingValue !== row.id)) {
      return json(
        errorBody({ error: "nonce_already_used", charged: "unknown", message: "This nonce belongs to another payment. Sign with a new nonce." }),
        409,
      );
    }
    return found;
  };
  const answer = async (): Promise<Response> => {
    const mine = await readMine();
    return mine instanceof Response ? mine : answerFromLedger(await reload(e, row), key, mine);
  };

  const existing = await readMine();
  if (existing instanceof Response) return existing;
  // 一度送った（送ったかもしれない）署名は、二度と送らない。チェーンだけを読む。
  if (existing && (existing.firstSent || existing.leaseActive || (existing.state !== "received" && existing.state !== "settling"))) {
    await resolve(e, key);
    return answer();
  }

  // 前の支払いが使われないまま終わっていれば、ここで open に戻る。
  if (row.status === "settling" && row.boundPaymentKey && row.boundPaymentKey !== paymentKeyOf(key)) {
    await resolve(e, keyOfBound(row.boundPaymentKey), 5);
    row = await reload(e, row);
  }
  row = await closeIfOver(e, row);
  const mineSoFar = row.status === "settling" && row.boundPaymentKey === paymentKeyOf(key);
  if (row.status !== "open" && !mineSoFar) return answerFromLedger(row, key, existing);

  // ここから先、送るまでに断る物は、この署名を一度も送っていない。
  const nowSec = Math.floor(Date.now() / 1000);
  const validBeforeSec = Number(auth.validBefore);
  const inWindow = signatureWindowOk({
    validAfterSec: Number(auth.validAfter),
    validBeforeSec,
    expiresAt: row.expiresAt,
    now: new Date(),
    minLeftSec: INVOICE_MIN_VALIDITY_SECONDS,
  });
  if (!inWindow) {
    if (mineSoFar) {
      await resolve(e, key);
      return answer();
    }
    return refuse(row, "signature_window", "The signature has to be valid now, and to end within 60 seconds and before the request expires. Nothing was sent.");
  }
  // 請求を押さえた後（送る前）に店の財布が一覧に載った時も送らない。署名の期限が過ぎれば open に戻り、そこで取り消される。
  if (e.isBlocked(row.payTo)) return json(errorBody({ error: "seller_not_accepted", charged: false, message: "vet402 does not send payments to this wallet. Nothing was sent." }), 403);
  if (e.isBlocked(key.payer)) return json(errorBody({ error: "payer_not_accepted", charged: false, message: "vet402 does not take payments from this wallet. Nothing was sent." }), 403);
  if (!(await signedByPayer(row.network, auth, payment.payload.signature))) {
    return refuse(row, "signature_does_not_match_from", "The signature is not by the wallet in `from`. Nothing was sent.");
  }
  const accept = { ...terms, maxTimeoutSeconds: Math.max(1, validBeforeSec - nowSec) };
  if (!e.facilitatorReady()) return unavailable(false);
  const url = invoiceUrl(row.id);
  const verified = await e.verify(payment, url, undefined, accept, { bazaar: false }).catch((err) => {
    logServerErrorSafe("invoice_verify", err);
    return null;
  });
  if (!verified) return unavailable(false);
  if (!verified.isValid) {
    const reason = logSafeReason(verified.invalidReason);
    return CDP_PRE_BROADCAST_REASONS.has(reason)
      ? refuse(row, reason, verifyRefusalMessage(row, reason))
      : refuse(row, reason, "The payment check refused this signature. vet402 did not send it. Check your wallet before you pay again.", "unknown");
  }
  if (Date.now() - e.startedAt > INVOICE_SETTLE_START_BY_MS) return unavailable(false);

  if (!existing) {
    await insertReceivedInvoiceAuth(e.db, {
      ...key,
      authHash: hash,
      payTo: row.payTo,
      asset: row.asset,
      valueAtomic: row.amountAtomic,
      validAfter: Number(auth.validAfter),
      validBefore: validBeforeSec,
      invoiceId: row.id,
    });
  }
  const proof = await takeInvoice(e.db, row.id, key);
  if (!proof) return answer();
  const token = randomUUID();
  // 貸し出しを取り、送信の印を付けられた 1 つの要求だけが送る。
  if (!(await claimInvoiceAuthorization(store, proof, key, hash, token)) || !(await store.markSending(key, token))) return answer();

  const outcome: SettleOutcome = await e.settle(payment, url, undefined, accept, { bazaar: false }).catch((err) => {
    logServerErrorSafe("invoice_settle", err);
    return { kind: "unknown" as const, detail: "threw" };
  });
  const signal = classifyCdpSettle(outcome);
  // どの返事でも認可は pending。お金が動いたか、もう動かないかは、チェーンだけが決める。
  const noted =
    signal.kind === "success"
      ? recordInvoiceSettleResponse(e.db, proof, {
          key,
          leaseToken: token,
          tx: signal.result.transaction.toLowerCase(),
          paymentResponse: b64json(signal.result),
        })
      : store.finishPending(key, token, signal.reason ?? "settle_unknown");
  // 書けなければ、貸し出しが切れた後に見回りが読む。
  await noted.catch((err) => logServerErrorSafe("invoice_settle_note", err));

  if (signal.kind === "rejected_pre_record") {
    const wait = Math.max(1, validBeforeSec - Math.floor(Date.now() / 1000) + 5);
    return json(
      errorBody({
        error: signal.reason,
        charged: false,
        message: "The payment service refused this payment before it was sent. The request takes a new payment after this signature has expired.",
      }),
      409,
      { "Retry-After": String(wait) },
    );
  }
  const until = Math.min(Date.now() + INVOICE_CONFIRM_WAIT_MS, e.startedAt + INVOICE_ANSWER_BY_MS);
  do {
    await e.sleep(1_500);
    await resolve(e, key);
    row = await reload(e, row);
  } while (row.status === "settling" && Date.now() < until);
  return answer();
}
