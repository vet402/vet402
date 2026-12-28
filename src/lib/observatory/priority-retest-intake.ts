// ============================================================
// POST /api/v1/sellers/priority-retest の中身（SAFE_PAY C3・2026-12-07 オーナー承認で開いた）。
//
// 順序（お金が動くのは settle だけ）:
//   1. 本文（url・method）を読む。目録に無い・測れない掲載・同じ掲載の申し込みが回っている → 払わせずに返す（どれも軽い 1 行の読み）
//   2. PAYMENT-SIGNATURE が無ければ 402（Base の USDC・exact・値段・受け取り先は paid/check と同じ）。重い候補 SQL は走らせない
//      （支払いの無い POST で重い判定を回させない・2026-12-09 監査 N4）
//   3. parsePaymentHeader（網・資産・受け取り先・額）→ checkSignature（手元の署名の確かめ）
//   4. 毎時の回が今この掲載を買えるか（l1-runner.ts の priorityRetestPurchaseGate: 停止スイッチ・日次の予算・売り手ごとの上限・
//      Celo の別枠・冷却・初回購入の枠・実績のない売り手の上限・申し込みごとに 1 回）。買えない・部品が読めないなら settle せずに断る
//      （charged: false・2026-12-09）
//   5. CDP の verify
//   6. 申し込みの行を予約で入れる（payment_ref = reserved:<from>:<nonce>）。同じ掲載の開いた行があれば部分一意索引で入らず、
//      settle せずに 409 already_queued（同時の 2 つの申し込みで二重に払わせない・2026-12-09）
//   7. settle。済んだら x402_overage_payments への 1 行と予約の確定を 1 つの SQL 文で（同じ tx は 2 回目を拒む）。
//      断られたら予約を消す。結果が分からなければ予約を unknown:<from>:<nonce> に替えて残す
//
// 状態を読む口（GET ?id=<申し込みの id>・2026-12-09 監査）: handlePriorityRetestStatus。止めている間も動く。
// ============================================================
import { facilitatorUnavailableDetail, signatureRefusal } from "@/lib/x402/next-step";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import {
  BadPayment,
  MIN_VALIDITY_SECONDS,
  b64json,
  checkSignature,
  parsePaymentHeader,
  paymentRequirements,
  type BasePaymentPayload,
} from "@/lib/x402/base-usdc";
import { cdpConfigured, payerOf, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { paidCheckRails } from "@/lib/paid-check/config";
import { isOwnOveragePayer } from "@/lib/paid-check/ledger";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  PRIORITY_RETEST_FREE_PATH,
  PRIORITY_RETEST_PRICED,
  confirmPaidPriorityRetest,
  findCatalogListing,
  markUnknownPriorityRetest,
  newPriorityRetestRequest,
  openPriorityRetestFor,
  priorityRetestPriceAtomic,
  priorityRetestPriceLabel,
  priorityRetestReservationRef,
  priorityRetestTableReady,
  readPriorityRetestStatus,
  isPriorityRetestId,
  releasePriorityRetestReservation,
  reservePriorityRetest,
  closeStaleReservationFor,
  priorityRetestSignatureId,
  priorityRetestPaymentRefOf,
  type CatalogListing,
  type PriorityRetestDb,
  type PriorityRetestRow,
} from "./priority-retest";
import type { PriorityRetestPurchaseGate } from "./l1-runner";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";

/** paid/check と同じ: これを過ぎたら settle を始めない（maxDuration 60 秒の内に答えを返す）。 */
export const PRIORITY_RETEST_SETTLE_START_BY_MS = 38_000;
const RL_LIMIT = 10;
const RL_WINDOW_MS = 60_000;
const MAX_BODY_BYTES = 4096;

const EXPOSE = "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Status";

export type PriorityRetestIntakeDeps = {
  priced?: boolean;
  db?: PriorityRetestDb | null;
  findListing?: (url: string, method: "GET" | "POST") => Promise<CatalogListing | null>;
  verifyPayment?: typeof verifyPayment;
  settlePayment?: typeof settlePayment;
  isOwnPayer?: (network: string, payer: string | null) => Promise<boolean>;
  now?: () => Date;
  nowMs?: () => number;
  newId?: () => string;
  /** 払わせる前の「今この掲載を買えるか」。既定は l1-runner.ts の priorityRetestPurchaseGate（毎時の回と同じ部品）。 */
  purchaseGate?: (db: PriorityRetestDb, input: { endpointId: string; requestId: string }) => Promise<PriorityRetestPurchaseGate>;
};

async function defaultPurchaseGate(db: PriorityRetestDb, input: { endpointId: string; requestId: string }): Promise<PriorityRetestPurchaseGate> {
  // l1-runner は重い（各チェーンの署名の部品）ので、払わせる前の判定のときだけ読む（priority-retest.ts の runL1Batch と同じ形）。
  const { priorityRetestPurchaseGate } = await import("./l1-runner");
  return priorityRetestPurchaseGate(db as Parameters<typeof priorityRetestPurchaseGate>[0], input);
}

/** PG のエラーコード（SQLSTATE）。drizzle は原因を err.cause に包むので、そちらも見る。無ければ null。 */
export function pgErrorCode(err: unknown): string | null {
  const own = (err as { code?: unknown } | null)?.code;
  if (typeof own === "string" && own.length > 0) return own;
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof cause === "string" && cause.length > 0 ? cause : null;
}

/** 次の UTC 0 時までの秒（日次の予算と売り手ごとの上限が戻る時刻・Retry-After）。 */
function secondsToNextUtcDay(now: Date): string {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return String(Math.max(1, Math.ceil((next - now.getTime()) / 1000)));
}

/**
 * 買えない理由を、既存の流儀の HTTP の番号と error コードへ。どれも払う前（charged: false）。
 *   停止（spending_halted・L1 の主スイッチ off）→ 503 spending_halted（demo の L1 と同じ語）
 *   日次の予算・Celo の別枠 → 503 purchase_budget_exhausted（Retry-After は次の UTC 0 時）
 *   売り手ごとの上限 → 503 seller_daily_cap_reached（同上）
 *   1 件の上限を超える値段・候補にならない（冷却・初回購入の枠・実績のない売り手の上限・自分の掲載など）→ 422 listing_not_purchasable
 *   判定の部品が読めない（gate_unreadable）→ 503 temporarily_unavailable（読めないまま通さない・2026-12-09 監査 N2）
 */
function gateRefusal(gate: Exclude<PriorityRetestPurchaseGate, { ok: true }>, now: Date): { status: number; error: string; retryAfter?: string } {
  switch (gate.reason) {
    case "spending_halted":
    case "l1_disabled":
      return { status: 503, error: "spending_halted" };
    case "daily_budget":
    case "chain_daily_cap":
      return { status: 503, error: "purchase_budget_exhausted", retryAfter: secondsToNextUtcDay(now) };
    case "seller_daily_cap":
      return { status: 503, error: "seller_daily_cap_reached", retryAfter: secondsToNextUtcDay(now) };
    case "over_purchase_cap":
    case "not_selectable":
      return { status: 422, error: "listing_not_purchasable" };
    case "gate_unreadable":
      return { status: 503, error: "temporarily_unavailable", retryAfter: "60" };
  }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { "Cache-Control": "no-store", "Access-Control-Expose-Headers": EXPOSE, ...extra };
}

function json(body: unknown, status: number, rate: Record<string, string>, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...rate, ...headers(extra) } });
}

/**
 * 402 の本文。accepts は paid/check と同じ paymentRequirements（額だけこの口の値段）。
 * resource.description は 3 文・500 字まで（2026-12-09 監査・字数は 2026-12-23。CDP は 501 字から判定を返さない）。L0・L1 を初めて読む開発者向けに言い換える。返金・判定・状態の読み方・無料の口は
 * terms に分けて置く（x402 の決まった欄ではないので、知らない払い手は読み飛ばす）。
 */
export const PRIORITY_RETEST_VERDICT_LINE = "Paying does not buy a better verdict. The new purchase can move it either way.";
export function priorityRetestX402Body(resourceUrl: string, payTo: string, error?: string) {
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: resourceUrl,
      description: `Paid priority re-measure of one catalogued listing, ${priorityRetestPriceLabel()} on Base (eip155:8453) via the CDP x402 facilitator. vet402 runs L0, a free check of the listing's 402 answer, on the first hourly run after payment, then tries L1, a real paid purchase, on the hourly runs after L0, for up to 24 hours. If no paid L1 attempt is made in that time, or vet402 could not record or confirm the payment, the operator returns the same USDC amount by hand to the wallet that paid, within 7 days of the paid request.`,
      mimeType: "application/json",
    },
    accepts: [paymentRequirements({ amount: priorityRetestPriceAtomic(), payTo })],
    terms: {
      verdict: PRIORITY_RETEST_VERDICT_LINE,
      refund: "A request closes as expired when no paid L1 attempt is made for it within 24 hours (the daily budget, the per-seller cap, the spending stop or a failed L0 can hold the purchase back), and as refused when the listing leaves the catalog after payment or vet402 could not record the payment or confirm that it settled (the request is then not measured, and the operator checks the payment on chain). For either, the operator returns the same amount of USDC by hand to the wallet that paid, within 7 days of the paid request.",
      status: `GET ${resourceUrl}?id=<id from the 200 answer>`,
      terms_url: "https://vet402.com/legal/terms#priority-re-measure",
      free_request: PRIORITY_RETEST_FREE_PATH,
    },
  };
}

function payment402(resourceUrl: string, payTo: string, rate: Record<string, string>, error?: string): NextResponse {
  const body = priorityRetestX402Body(resourceUrl, payTo, error);
  return json(error ? { ...body, charged: false } : body, 402, rate, { "PAYMENT-REQUIRED": b64json(body) });
}

function dueBody(row: PriorityRetestRow) {
  return {
    id: row.id,
    url: row.url,
    method: row.method,
    status: row.status,
    requested_at: row.requestedAt.toISOString(),
    l0_due_at: row.l0DueAt.toISOString(),
    l1_due_at: row.l1DueAt.toISOString(),
  };
}

/**
 * 409 already_queued の答え（2026-12-09 証明の監査）。申し込みの id は入れない: id は状態を読む GET の鍵で、
 * 払った人の 200 の答えにだけ入れる（他人の申し込みの状態を読ませない）。
 */
function queuedBody(row: PriorityRetestRow) {
  const { id: _id, ...rest } = dueBody(row);
  void _id;
  return rest;
}

async function readBody(request: NextRequest): Promise<{ url: string; method?: string } | null> {
  const text = await request.text().catch(() => "");
  if (text.length === 0 || Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { url, method } = parsed as { url?: unknown; method?: unknown };
  if (typeof url !== "string") return null;
  if (method !== undefined && typeof method !== "string") return null;
  return { url, method };
}

export async function handlePriorityRetest(request: NextRequest, deps: PriorityRetestIntakeDeps = {}): Promise<NextResponse> {
  const gate = await publicRateLimit(request, "priority-retest", RL_LIMIT, RL_WINDOW_MS);
  if (!gate.ok) return gate.response as NextResponse;
  const rate = gate.headers;

  if (!(deps.priced ?? PRIORITY_RETEST_PRICED)) {
    return json({ priced: false, accepting: false, reason: "not_priced", free_request: PRIORITY_RETEST_FREE_PATH }, 503, rate);
  }
  const base = paidCheckRails().base;
  if (!base) return json({ error: "payment_not_configured", charged: false }, 503, rate);

  const input = await readBody(request);
  if (!input) return json({ error: "invalid_body", expected: '{"url":"https://…","method":"GET"}', charged: false }, 400, rate);
  const method = (input.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") return json({ error: "invalid_method", charged: false }, 400, rate);

  const db = deps.db === undefined ? getDb() : deps.db;
  if (!db) return json({ error: "temporarily_unavailable", charged: false }, 503, rate);
  if (!(await priorityRetestTableReady(db))) return json({ error: "not_accepting_yet", charged: false }, 503, rate);

  // 目録に無い URL・測れない掲載は払う前に返す。
  const probe = newPriorityRetestRequest({ url: input.url, method, network: "eip155:8453", payTo: base.payTo }, new Date(0), "x");
  if (!probe.ok) return json({ error: probe.error, charged: false }, 400, rate);
  const listing = await (deps.findListing ?? findCatalogListing)(input.url, method);
  if (!listing) {
    return json({ error: "not_in_catalog", charged: false, free_request: PRIORITY_RETEST_FREE_PATH }, 404, rate);
  }
  const now = (deps.now ?? (() => new Date()))();
  const built = newPriorityRetestRequest(
    { url: input.url, method, network: listing.network ?? "", payTo: listing.payTo ?? "" },
    now,
    (deps.newId ?? randomUUID)(),
  );
  if (!built.ok) return json({ error: `listing_${built.error}`, charged: false, free_request: PRIORITY_RETEST_FREE_PATH }, 422, rate);
  let row = built.row;

  const open = await openPriorityRetestFor(db, row.url, row.method);
  if (open) return json({ error: "already_queued", charged: false, request: queuedBody(open) }, 409, rate);

  const resourceUrl = `${request.nextUrl.origin}${request.nextUrl.pathname}`;
  const paymentSig = request.headers.get("PAYMENT-SIGNATURE");
  if (!paymentSig) return payment402(resourceUrl, base.payTo, rate);

  // ここから paid/check の x402 の口と同じ部品。
  const nowMs = deps.nowMs ?? Date.now;
  const started = nowMs();
  const amount = priorityRetestPriceAtomic();
  const req = paymentRequirements({ amount, payTo: base.payTo });
  let payment: BasePaymentPayload;
  try {
    payment = parsePaymentHeader(paymentSig, undefined, req);
  } catch (err) {
    if (err instanceof BadPayment) return payment402(resourceUrl, base.payTo, rate, err.reason);
    throw err;
  }
  if (!(await checkSignature(payment))) {
    const pl = payment.payload as { signature?: unknown; authorization: { from: string } };
    return payment402(resourceUrl, base.payTo, rate, await signatureRefusal(pl.authorization, pl.signature));
  }

  // 2026-12-09 証明の監査: 残高の無い使い捨ての鍵で重い判定を走らせないよう、CDP の verify（残高と署名）を判定より先にする。
  if (!cdpConfigured()) return json({ error: "facilitator_unconfigured", charged: false }, 503, rate);

  try {
    const verified = await (deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, req, { bazaar: false });
    if (!verified.isValid) return payment402(resourceUrl, base.payTo, rate, verified.invalidReason ?? "payment_invalid");
  } catch (err) {
    logServerErrorSafe("priority_retest_verify", err);
    return json({ error: "facilitator_unavailable", charged: false, detail: facilitatorUnavailableDetail(MIN_VALIDITY_SECONDS) }, 502, rate);
  }

  // 署名つきの POST だけ、払わせる前に毎時の回が今この掲載を買えるかを確かめる（重い候補 SQL）。判定は l1-runner の部品そのもの。
  let purchase: PriorityRetestPurchaseGate;
  try {
    purchase = await (deps.purchaseGate ?? defaultPurchaseGate)(db, { endpointId: listing.id, requestId: row.id });
  } catch (err) {
    logServerErrorSafe("priority_retest_gate", err);
    return json({ error: "temporarily_unavailable", charged: false }, 503, rate);
  }
  if (!purchase.ok) {
    const refusal = gateRefusal(purchase, now);
    return json(
      { error: refusal.error, reason: purchase.reason, charged: false, free_request: PRIORITY_RETEST_FREE_PATH },
      refusal.status,
      rate,
      refusal.retryAfter ? { "Retry-After": refusal.retryAfter } : {},
    );
  }

  if (nowMs() - started > PRIORITY_RETEST_SETTLE_START_BY_MS) {
    return json({ error: "too_slow_retry", charged: false }, 503, rate, { "Retry-After": "1" });
  }

  // settle の前に申し込みの行を予約で入れる。同じ掲載の開いた行（同時のもう 1 つの申し込みを含む）があれば入らない＝払わせない。
  const auth = (payment.payload as { authorization?: { from?: string; nonce?: string } }).authorization;
  const from = String(auth?.from ?? "").toLowerCase();
  // 2026-12-09 監査 4 回目: nonce も小文字に揃える（大文字の同じ nonce を別の署名として通さない）。
  const nonce = String(auth?.nonce ?? "").toLowerCase();
  const reservationRef = priorityRetestReservationRef(from, nonce);
  const unknownRef = `unknown:${from}:${nonce}`;
  // 2026-12-09 監査 5 回目: id を署名から作り、主キーで同じ署名の 2 件目を断つ（priorityRetestSignatureId）。
  row = { ...row, id: priorityRetestSignatureId(from, nonce, process.env.CDP_API_KEY_SECRET ?? "") };
  let reserved: "reserved" | "taken" | "payment_used";
  try {
    await closeStaleReservationFor(db, row.url, row.method, new Date(nowMs()));
    reserved = await reservePriorityRetest(db, row, reservationRef, unknownRef);
  } catch (err) {
    // 部分一意索引がまだ無い DB でもここに来る（ON CONFLICT の指定が通らない・42P10）。払わせずに断る。
    // ログに PG のエラーコード（drizzle は原因を err.cause に包む）を出す（2026-12-09 監査 SRE#5）。
    logServerErrorSafe("priority_retest_reserve_failed", new Error(`pg_code=${pgErrorCode(err) ?? "none"} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
    return json({ error: "not_accepting_yet", charged: false }, 503, rate);
  }
  if (reserved === "payment_used") {
    // この申し込みでは settle していない。先の申し込みの settle が不明だった（返金の対象）なら、それを伝え、状態を読む id を返す
    // （署名を持つのは払った本人だけ）。
    const prior = await priorityRetestPaymentRefOf(db, row.id).catch(() => null);
    if (prior !== null && prior.startsWith("unknown:")) {
      return json({ error: "payment_already_used", charged: false, earlier_payment: "unconfirmed", id: row.id }, 409, rate);
    }
    return json({ error: "payment_already_used", charged: false }, 409, rate);
  }
  if (reserved === "taken") {
    const queued = await openPriorityRetestFor(db, row.url, row.method).catch(() => null);
    return json({ error: "already_queued", charged: false, ...(queued ? { request: queuedBody(queued) } : {}) }, 409, rate);
  }
  const release = async () => {
    try {
      await releasePriorityRetestReservation(db, row.id, reservationRef);
    } catch (err) {
      // 消せなかった予約は毎時の回が 15 分後に refused で閉じる（測らない・金を使わない）。
      logServerErrorSafe("priority_retest_release_failed", new Error(`${reservationRef} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
    }
  };

  let outcome: Awaited<ReturnType<typeof settlePayment>>;
  try {
    outcome = await (deps.settlePayment ?? settlePayment)(payment, resourceUrl, fetch, req, { bazaar: false });
  } catch (err) {
    // 投げた settle は済んだかもしれない。分からないものとして予約を残す（下の unknown と同じ）。
    outcome = { kind: "unknown", detail: err instanceof Error ? err.message : "settle_threw" } as Awaited<ReturnType<typeof settlePayment>>;
  }
  // 放送の前に断られたと言い切れる語だけを「課金していない」とする。ほかの失敗は、動いたかもしれないものとして残す。
  if (outcome.kind === "failed" && classifyCdpSettle(outcome).kind !== "rejected_pre_record") {
    outcome = { kind: "unknown", detail: "success_false_reason_not_pre_broadcast" };
  }
  if (outcome.kind === "failed") {
    await release();
    return payment402(resourceUrl, base.payTo, rate, outcome.result.errorReason ?? "settlement_failed");
  }

  if (outcome.kind === "unknown") {
    const ref = unknownRef;
    logServerErrorSafe("priority_retest_settle_unknown", new Error(`${outcome.detail} ${ref} request=${row.id}`));
    try {
      const put = await markUnknownPriorityRetest(db, row.id, reservationRef, ref);
      if (put === "reused") {
        await release();
        return json({ error: "payment_already_used", charged: "unknown" }, 409, rate);
      }
      if (put === "reservation_missing") throw new Error("reservation_missing");
    } catch (err) {
      logServerErrorSafe("priority_retest_record_failed", new Error(`${ref} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
      return json({ error: "record_failed", id: row.id, charged: "unknown", refund: "vet402 could not record this request. It closes as refused within about an hour (read it with GET ?id=), and the operator returns the same amount of USDC to the paying wallet within 7 days of the paid request.", free_request: PRIORITY_RETEST_FREE_PATH }, 500, rate);
    }
    // 2026-12-09 監査 5 回目: 結果の分からない支払いでは測らない（受けない）。払われていれば運営者が 7 日以内に同じ財布へ返す。
    return json(
      {
        accepted: false,
        error: "payment_unconfirmed",
        // 状態（refused・refund_by）を GET ?id= で読める。
        id: row.id,
        charged: "unknown",
        refund: "This request is not measured. If the payment moved on chain, the operator returns the same amount of USDC to the paying wallet within 7 days of the paid request.",
        free_request: PRIORITY_RETEST_FREE_PATH,
      },
      502,
      rate,
      { "X-Payment-Status": "unknown" },
    );
  }

  const tx = outcome.result.transaction;
  const network = outcome.result.network ?? req.network;
  const payer = payerOf(outcome.result);
  const isOwn = deps.isOwnPayer ? await deps.isOwnPayer(network, payer) : await isOwnOveragePayer({ network, payer });
  let put: "confirmed" | "reused" | "reservation_missing";
  try {
    put = await confirmPaidPriorityRetest(db, row.id, reservationRef, { network, payer, amountAtomic: amount, tx, isOwnWallet: isOwn });
  } catch (err) {
    // 支払いは済んでいて確定を書けなかった。予約の行（reserved:<from>:<nonce>）は残り、毎時の回が 15 分後に refused で閉じる。tx も残す。
    logServerErrorSafe("priority_retest_record_failed", new Error(`tx=${tx} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
    return json({ error: "record_failed", id: row.id, charged: true, transaction: tx, refund: "vet402 could not record this request. It closes as refused within about an hour (read it with GET ?id=), and the operator returns the same amount of USDC to the paying wallet within 7 days of the paid request.", free_request: PRIORITY_RETEST_FREE_PATH }, 500, rate);
  }
  if (put === "reused") {
    await release();
    return json({ error: "payment_already_used", transaction: tx }, 409, rate);
  }
  if (put === "reservation_missing") {
    logServerErrorSafe("priority_retest_record_failed", new Error(`tx=${tx} request=${row.id} reservation_missing`));
    return json({ error: "record_failed", charged: true, transaction: tx, refund: "vet402 has no record of this request. Keep the transaction: the operator returns the same amount of USDC to the paying wallet within 7 days of the paid request once it is reported (support@vet402.com) or found in the settle log.", free_request: PRIORITY_RETEST_FREE_PATH }, 500, rate);
  }
  return json(
    {
      accepted: true,
      ...dueBody(row),
      payment: { status: "settled", network, amount, transaction: tx },
      free_request: PRIORITY_RETEST_FREE_PATH,
    },
    200,
    rate,
    { "X-Payment-Status": "settled", "PAYMENT-RESPONSE": b64json(outcome.result) },
  );
}

/**
 * GET /api/v1/sellers/priority-retest?id=<申し込みの id>（2026-12-09 監査）。申し込み 1 件の状態だけを返す。id は支払いの署名とサーバーの鍵から作る HMAC の UUID・鍵なしでは作れない で、
 * POST の 200 の答えにだけ入るので、知っている人（払った人）だけが読める。払い手・tx は返さない。止めている間も動く。
 */
export async function handlePriorityRetestStatus(request: NextRequest, deps: { db?: PriorityRetestDb | null } = {}): Promise<NextResponse> {
  const gate = await publicRateLimit(request, "priority-retest-status", 30, RL_WINDOW_MS);
  if (!gate.ok) return gate.response as NextResponse;
  const rate = gate.headers;
  const params = request.nextUrl.searchParams;
  const unknown = [...params.keys()].filter((k) => k !== "id");
  if (unknown.length > 0) return json(errorBody({ error: "invalid_request", message: "id is the only query parameter here. Example: ?id=<the id from the 200 answer of the POST>", unknown_params: unknown }), 400, rate);
  const id = params.get("id") ?? "";
  if (!isPriorityRetestId(id)) return json(errorBody({ error: "invalid_id", message: "id must be the id from the 200 answer of the POST.", expected: "?id=<the id from the 200 answer of the POST>" }), 400, rate);
  const db = deps.db === undefined ? getDb() : deps.db;
  if (!db) return json(errorBody({ error: "temporarily_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), 503, rate);
  try {
    const body = await readPriorityRetestStatus(db, id);
    if (!body) return json(errorBody({ error: "not_found", message: "No priority re-test has this id. Use the id from the 200 answer of the POST. To verify a URL before paying, call GET https://vet402.com/api/v1/check?url=<https URL>." }), 404, rate);
    return json(body, 200, rate);
  } catch (err) {
    logServerErrorSafe("priority_retest_status_read", err);
    return json(errorBody({ error: "temporarily_unavailable", message: RECORDS_UNREADABLE_MESSAGE }), 503, rate);
  }
}
