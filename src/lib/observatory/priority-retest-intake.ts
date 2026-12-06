// ============================================================
// POST /api/v1/sellers/priority-retest の中身（SAFE_PAY C3・2026-12-07 オーナー承認で開いた）。
//
// 順序（お金が動くのは最後の settle だけ）:
//   1. 本文（url・method）を読む。目録に無い・測れない掲載・同じ掲載の申し込みが回っている → 払わせずに返す
//   2. PAYMENT-SIGNATURE が無ければ 402（Base の USDC・exact・5000000 units・受け取り先は paid/check と同じ）
//   3. paid/check と同じ部品で確かめる: parsePaymentHeader（網・資産・受け取り先・額）→ checkSignature → CDP の verify
//   4. settle。済んだら x402_overage_payments と priority_retest_requests に 1 つの SQL 文で入れる（同じ tx は 2 回目を拒む）
// ============================================================
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { publicRateLimit } from "@/lib/api/public-route";
import { getDb } from "@/lib/db/client";
import {
  BadPayment,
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
  findCatalogListing,
  insertPaidPriorityRetest,
  insertUnknownPaymentPriorityRetest,
  newPriorityRetestRequest,
  openPriorityRetestFor,
  priorityRetestPriceAtomic,
  priorityRetestPriceLabel,
  priorityRetestTableReady,
  type CatalogListing,
  type PriorityRetestDb,
  type PriorityRetestRow,
} from "./priority-retest";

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
};

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { "Cache-Control": "no-store", "Access-Control-Expose-Headers": EXPOSE, ...extra };
}

function json(body: unknown, status: number, rate: Record<string, string>, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...rate, ...headers(extra) } });
}

/** 402 の本文。accepts は paid/check と同じ paymentRequirements（額だけこの口の値段）。 */
export function priorityRetestX402Body(resourceUrl: string, payTo: string, error?: string) {
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: resourceUrl,
      description: `Paid priority re-measure of one catalogued listing: vet402 runs L0 within 1 hour and L1 within 24 hours. ${priorityRetestPriceLabel()} on Base (eip155:8453) via the CDP x402 facilitator. Paying does not change a verdict. The free re-measure request stays at ${PRIORITY_RETEST_FREE_PATH}.`,
      mimeType: "application/json",
    },
    accepts: [paymentRequirements({ amount: priorityRetestPriceAtomic(), payTo })],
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
  const row = built.row;

  const open = await openPriorityRetestFor(db, row.url, row.method);
  if (open) return json({ error: "already_queued", charged: false, request: dueBody(open) }, 409, rate);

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
  if (!(await checkSignature(payment))) return payment402(resourceUrl, base.payTo, rate, "signature_does_not_match_from");
  if (!cdpConfigured()) return json({ error: "facilitator_unconfigured", charged: false }, 503, rate);

  try {
    const verified = await (deps.verifyPayment ?? verifyPayment)(payment, resourceUrl, fetch, req, { bazaar: false });
    if (!verified.isValid) return payment402(resourceUrl, base.payTo, rate, verified.invalidReason ?? "payment_invalid");
  } catch (err) {
    logServerErrorSafe("priority_retest_verify", err);
    return json({ error: "facilitator_unavailable", charged: false }, 502, rate);
  }

  if (nowMs() - started > PRIORITY_RETEST_SETTLE_START_BY_MS) {
    return json({ error: "too_slow_retry", charged: false }, 503, rate, { "Retry-After": "1" });
  }
  const outcome = await (deps.settlePayment ?? settlePayment)(payment, resourceUrl, fetch, req, { bazaar: false });
  if (outcome.kind === "failed") {
    return payment402(resourceUrl, base.payTo, rate, outcome.result.errorReason ?? "settlement_failed");
  }

  if (outcome.kind === "unknown") {
    const auth = (payment.payload as { authorization?: { from?: string; nonce?: string } }).authorization;
    const ref = `unknown:${String(auth?.from ?? "").toLowerCase()}:${String(auth?.nonce ?? "")}`;
    logServerErrorSafe("priority_retest_settle_unknown", new Error(`${outcome.detail} ${ref} request=${row.id}`));
    try {
      const put = await insertUnknownPaymentPriorityRetest(db, row, ref);
      if (put === "reused") return json({ error: "payment_already_used", charged: "unknown" }, 409, rate);
    } catch (err) {
      logServerErrorSafe("priority_retest_record_failed", new Error(`${ref} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
      return json({ error: "record_failed", charged: "unknown" }, 500, rate);
    }
    return json(
      { accepted: true, ...dueBody(row), payment: { status: "unknown" }, free_request: PRIORITY_RETEST_FREE_PATH },
      200,
      rate,
      { "X-Payment-Status": "unknown" },
    );
  }

  const tx = outcome.result.transaction;
  const network = outcome.result.network ?? req.network;
  const payer = payerOf(outcome.result);
  const isOwn = deps.isOwnPayer ? await deps.isOwnPayer(network, payer) : await isOwnOveragePayer({ network, payer });
  let put: "inserted" | "reused";
  try {
    put = await insertPaidPriorityRetest(db, row, { network, payer, amountAtomic: amount, tx, isOwnWallet: isOwn });
  } catch (err) {
    // 支払いは済んでいて行が無い。tx を残して手で入れ直す。
    logServerErrorSafe("priority_retest_record_failed", new Error(`tx=${tx} request=${row.id} ${err instanceof Error ? err.message : "error"}`));
    return json({ error: "record_failed", charged: true, transaction: tx }, 500, rate);
  }
  if (put === "reused") {
    return json({ error: "payment_already_used", transaction: tx }, 409, rate);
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
