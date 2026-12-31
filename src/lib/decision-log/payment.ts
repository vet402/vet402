// POST /api/v1/decision-log/payment — 同意した鍵が Celo の支払い取引番号を届ける。
// 照合の純関数と、鍵つき HTTP の入口。答えとログに鍵・URL の query・他人の行を出さない。
import { NextResponse } from "next/server";
import { sql, type SQLWrapper } from "drizzle-orm";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { authenticateApiRequest } from "@/lib/api/guard";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import {
  DECISION_LOG_CHAIN,
  decisionLogSellerUrl,
} from "@/lib/api/decision-log";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { declaredFromAccept } from "@/lib/after-pay/check";
import { paidAt } from "@/lib/after-pay/deps";
import type { PaymentProof } from "@/lib/payment-proof/handle";
import {
  classifyPaymentNetwork,
  isReadableTx,
  readPaymentOnChain,
  settlementTxMessage,
  type ChainMovement,
  type PaymentProofReaders,
} from "@/lib/payment-proof/chain";
import { evmChainFor } from "@/lib/observatory/x402-payer";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "@/lib/db/schema";

export const DECISION_LOG_PAYMENT_BODY_MAX = 2048;
export const DECISION_LOG_PAYMENT_RATE = 60;
export const DECISION_LOG_PAYMENT_WINDOW_MS = 60_000;
export const DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S = 30;
const PAYMENT_MATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

export function amountFromAcceptRaw(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const amount = (raw as { amount?: unknown }).amount;
  return typeof amount === "string" && amount.trim() !== "" ? amount : null;
}

export type CeloListingRow = {
  method: string;
  canonicalUrl: string;
  accepts: { payTo: string; asset: string | null; amount: string }[];
};

export type PaymentMatchField = "status" | "ambiguous" | "pay_to" | "asset" | "amount" | "listing";

export const DECISION_LOG_PAYMENT_MESSAGE = {
  invalid_body: "The body must be a JSON object with network, transaction and url.",
  invalid_network: "network must be eip155:42220 (Celo mainnet).",
  invalid_transaction: settlementTxMessage(DECISION_LOG_CHAIN),
  invalid_url: "url must be an absolute http or https URL.",
  invalid_method:
    "Add method or fix it to match a Celo listing for this url, then send the same transaction again. Do not pay again.",
  no_agreement: "This key has no Celo decision log agreement. Contact support.",
  no_decision: "Send the url you used for the decision. Do not pay again.",
  transaction_already_used: "Do not attach this transaction to this url. Do not pay again.",
  decision_already_recorded: "Do not pay again.",
  payment_not_matched: "Do not pay again.",
  payment_failed: "That transaction failed on chain. You may make a new payment.",
  temporarily_unavailable: "Try the same transaction again in 30 seconds. Do not pay again.",
  rate_limited: "Wait 60 seconds, then send the same transaction again. Do not pay again.",
  recorded_ok: "Done.",
} as const;

function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === "object" && current !== null && "code" in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string") return code;
    }
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return undefined;
}

function isLockUnavailable(error: unknown): boolean {
  const code = pgCode(error);
  return code === "55P03" || code === "40P01";
}

export function normalizeDecisionLogTx(raw: string): string | null {
  const t = raw.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(t)) return null;
  return t.toLowerCase();
}

export function normalizeListingMethod(method: string): string {
  return method.trim().toUpperCase();
}

function normalizeAddress(addr: string): string {
  return addr.trim().toLowerCase();
}

function normalizeAsset(asset: string): string {
  return asset.trim().toLowerCase();
}

/** 額は前後の空白を除いた10進整数。先頭0は無視。 */
export function amountsMatch(declared: string, paid: string): boolean {
  const a = declared.trim();
  const b = paid.trim();
  if (a === "" || b === "") return false;
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return false;
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
}

export function matchAcceptTriple(
  accept: { payTo: string; asset: string | null; amount: string },
  payment: { to: string; asset: string; amount: string },
): boolean {
  if (normalizeAddress(accept.payTo) !== normalizeAddress(payment.to)) return false;
  if (accept.asset !== null && payment.asset !== "") {
    if (normalizeAsset(accept.asset) !== normalizeAsset(payment.asset)) return false;
  }
  return amountsMatch(accept.amount, payment.amount);
}

export type AcceptMatchOutcome =
  | { ok: true }
  | { ok: false; field: Exclude<PaymentMatchField, "status" | "ambiguous" | "listing"> };

/** 1 つの accept の3つ組だけで照合。別の accept の値は混ぜない。 */
export function firstAcceptMatchField(
  accepts: CeloListingRow["accepts"],
  payment: { to: string | null; asset: string | null; amount: string | null },
): AcceptMatchOutcome {
  if (!payment.to || !payment.asset || payment.amount === null) {
    return { ok: false, field: "pay_to" };
  }
  const pay = { to: payment.to, asset: payment.asset, amount: payment.amount };
  let payToHit = false;
  let assetHit = false;
  for (const a of accepts) {
    if (normalizeAddress(a.payTo) === normalizeAddress(pay.to)) {
      payToHit = true;
      if (a.asset !== null && normalizeAsset(a.asset) !== normalizeAsset(pay.asset)) {
        assetHit = true;
        continue;
      }
      if (amountsMatch(a.amount, pay.amount)) return { ok: true };
      assetHit = true;
    }
  }
  if (!payToHit) return { ok: false, field: "pay_to" };
  if (assetHit) return { ok: false, field: "asset" };
  return { ok: false, field: "amount" };
}

export type MethodResolveResult =
  | { ok: true; method: string; listings: CeloListingRow[] }
  | { ok: false; error: "invalid_method" }
  | { ok: false; error: "listing" };

/** Celo の active 掲載だけ。canonical_url は decisionLogSellerUrl 済み。 */
export function resolveCeloListingsForMethod(
  all: CeloListingRow[],
  methodInput: string | undefined,
): MethodResolveResult {
  if (all.length === 0) return { ok: false, error: "listing" };
  const celo = all;
  if (methodInput === undefined || methodInput === null || String(methodInput).trim() === "") {
    if (celo.length >= 2) return { ok: false, error: "invalid_method" };
    return { ok: true, method: celo[0]!.method, listings: celo };
  }
  const want = normalizeListingMethod(String(methodInput));
  const matched = celo.filter((r) => r.method === want);
  if (matched.length >= 1) return { ok: true, method: want, listings: matched };
  if (celo.length >= 1) return { ok: false, error: "invalid_method" };
  return { ok: false, error: "listing" };
}

export function blockTimeInDecisionWindow(decidedAt: Date, blockIso: string): boolean {
  const blockMs = Date.parse(blockIso);
  if (!Number.isFinite(blockMs)) return false;
  const startSec = Math.floor(decidedAt.getTime() / 1000) * 1000;
  const endMs = startSec + PAYMENT_MATCH_WINDOW_MS;
  return blockMs >= startSec && blockMs <= endMs;
}

export type ChainCheckResult =
  | { ok: true; movement: ChainMovement }
  | { ok: false; status: number; error: string; field?: PaymentMatchField; message: string };

export function classifyChainMovement(movement: ChainMovement): ChainCheckResult {
  if (movement.state === "unavailable" || movement.state === "not_found") {
    return {
      ok: false,
      status: 503,
      error: "temporarily_unavailable",
      message: DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable,
    };
  }
  if (movement.state === "failed") {
    return {
      ok: false,
      status: 422,
      error: "payment_not_matched",
      field: "status",
      message: DECISION_LOG_PAYMENT_MESSAGE.payment_failed,
    };
  }
  if (movement.ambiguous === true) {
    return {
      ok: false,
      status: 422,
      error: "payment_not_matched",
      field: "ambiguous",
      message: DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched,
    };
  }
  if (movement.recipientUndecided === true) {
    return {
      ok: false,
      status: 422,
      error: "payment_not_matched",
      field: "ambiguous",
      message: DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched,
    };
  }
  if (movement.state !== "confirmed" || !movement.to || !movement.asset || movement.amount === null) {
    return {
      ok: false,
      status: 422,
      error: "payment_not_matched",
      field: "pay_to",
      message: DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched,
    };
  }
  return { ok: true, movement };
}

export type ParsedPaymentBody = {
  network: string;
  transaction: string;
  txLower: string;
  sellerUrl: string;
  method?: string;
};

export function parseDecisionLogPaymentBody(
  raw: string,
  value: unknown,
): { ok: true; body: ParsedPaymentBody } | { ok: false; error: string; message: string } {
  if (raw.length > DECISION_LOG_PAYMENT_BODY_MAX) {
    return { ok: false, error: "invalid_body", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_body };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "invalid_body", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_body };
  }
  const rec = value as Record<string, unknown>;
  if (typeof rec.network !== "string" || typeof rec.transaction !== "string" || typeof rec.url !== "string") {
    return { ok: false, error: "invalid_body", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_body };
  }
  const classified = classifyPaymentNetwork(rec.network);
  const caip =
    classified.kind === "supported"
      ? classified.network.kind === "evm"
        ? classified.network.caip
        : classified.network.caip
      : classified.caip;
  if (caip.toLowerCase() !== DECISION_LOG_CHAIN) {
    return { ok: false, error: "invalid_network", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_network };
  }
  const celoChain = evmChainFor(DECISION_LOG_CHAIN);
  if (!celoChain || !isReadableTx(rec.transaction.trim(), { kind: "evm", caip: DECISION_LOG_CHAIN, chain: celoChain })) {
    return { ok: false, error: "invalid_transaction", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_transaction };
  }
  const txLower = normalizeDecisionLogTx(rec.transaction);
  if (!txLower) {
    return { ok: false, error: "invalid_transaction", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_transaction };
  }
  const sellerUrl = decisionLogSellerUrl(rec.url);
  if (!sellerUrl) {
    return { ok: false, error: "invalid_url", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_url };
  }
  let method: string | undefined;
  if (rec.method !== undefined && rec.method !== null) {
    if (typeof rec.method !== "string") {
      return { ok: false, error: "invalid_method", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_method };
    }
    const m = normalizeListingMethod(rec.method);
    if (!/^[A-Z]{1,10}$/.test(m)) {
      return { ok: false, error: "invalid_method", message: DECISION_LOG_PAYMENT_MESSAGE.invalid_method };
    }
    method = m;
  }
  return {
    ok: true,
    body: { network: DECISION_LOG_CHAIN, transaction: rec.transaction.trim(), txLower, sellerUrl, method },
  };
}

type EntryRow = {
  id: string;
  decided_at: string;
  pay_to: string | null;
  tx_hash: string | null;
  seller_url: string;
  api_key_id: string;
};

export function pickEntryCandidate(
  rows: EntryRow[],
  blockIso: string,
  paymentPayTo: string,
): EntryRow | null | "pay_to_mismatch" {
  const blockMs = Date.parse(blockIso);
  const eligible = rows.filter((r) => {
    if (r.tx_hash !== null) return false;
    const d = new Date(r.decided_at);
    return blockTimeInDecisionWindow(d, blockIso);
  });
  if (eligible.length === 0) return null;
  const payToNorm = normalizeAddress(paymentPayTo);
  const withPayTo = eligible.filter((r) => {
    if (!r.pay_to || r.pay_to.trim() === "") return true;
    return normalizeAddress(r.pay_to) === payToNorm;
  });
  if (withPayTo.length === 0) return "pay_to_mismatch";
  withPayTo.sort((a, b) => {
    const ta = Date.parse(a.decided_at);
    const tb = Date.parse(b.decided_at);
    if (tb !== ta) return tb - ta;
    return b.id.localeCompare(a.id);
  });
  return withPayTo[0]!;
}

function jsonError(
  status: number,
  error: string,
  message: string,
  extra?: { field?: string; headers?: Record<string, string> },
): NextResponse {
  const body =
    extra?.field !== undefined
      ? errorBody({ error, field: extra.field, message })
      : errorBody({ error, message });
  return NextResponse.json(body, { status, headers: extra?.headers });
}

function successRecorded(decidedAt: string, txLower: string): NextResponse {
  return NextResponse.json({
    recorded: true,
    decided_at: decidedAt,
    transaction: txLower,
  });
}

export type DecisionLogPaymentDeps = {
  loadCeloListings: (sellerUrl: string) => Promise<CeloListingRow[]>;
  readChain: (
    tx: string,
    readers?: PaymentProofReaders,
  ) => Promise<ChainMovement>;
  blockTime: (payment: PaymentProof) => Promise<string | null>;
  now?: () => Date;
};

export async function handleDecisionLogPayment(
  request: Request,
  deps: DecisionLogPaymentDeps,
): Promise<Response> {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  const db = getDb();
  if (!db) {
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  try {
    const consented = rowsOf<{ ok: number }>(
      await db.execute(sql`
        SELECT 1 AS ok FROM decision_log_consents
        WHERE api_key_id = ${auth.ctx.apiKeyId}::uuid AND chain = ${DECISION_LOG_CHAIN}
        LIMIT 1
      `),
    );
    if (consented.length === 0) {
      return jsonError(403, "no_agreement", DECISION_LOG_PAYMENT_MESSAGE.no_agreement);
    }
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return jsonError(503, "temporarily_unavailable", RECORDS_UNREADABLE_MESSAGE, {
        headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
      });
    }
    logServerErrorSafe("decision_log_payment.consent_read", error);
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  let raw: string;
  try {
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > DECISION_LOG_PAYMENT_BODY_MAX) {
      return jsonError(400, "invalid_body", DECISION_LOG_PAYMENT_MESSAGE.invalid_body);
    }
    raw = await request.text();
  } catch {
    return jsonError(400, "invalid_body", DECISION_LOG_PAYMENT_MESSAGE.invalid_body);
  }

  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return jsonError(400, "invalid_body", DECISION_LOG_PAYMENT_MESSAGE.invalid_body);
  }

  const parsed = parseDecisionLogPaymentBody(raw, value);
  if (!parsed.ok) {
    return jsonError(400, parsed.error, parsed.message);
  }
  const body = parsed.body;

  try {
    const limited = await consumeIpRateLimit(
      `decision-log-payment:${auth.ctx.apiKeyId}`,
      DECISION_LOG_PAYMENT_RATE,
      DECISION_LOG_PAYMENT_WINDOW_MS,
    );
    if (!limited.allowed) {
      if (limited.unavailable) {
        return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
          headers: { "Retry-After": String(limited.retryAfter ?? DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
        });
      }
      return jsonError(429, "rate_limited", DECISION_LOG_PAYMENT_MESSAGE.rate_limited, {
        headers: { "Retry-After": String(limited.retryAfter ?? 60) },
      });
    }
  } catch (error) {
    logServerErrorSafe("decision_log_payment.rate_limit", error);
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  type ExistingRow = { id: string; api_key_id: string; seller_url: string; decided_at: string };
  let existing: ExistingRow[] = [];
  try {
    existing = rowsOf<ExistingRow>(
      await db.execute(sql`
        SELECT id::text AS id, api_key_id::text AS api_key_id, seller_url, decided_at::text AS decided_at
        FROM decision_log_entries
        WHERE lower(tx_hash) = ${body.txLower}
        LIMIT 2
      `),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return jsonError(503, "temporarily_unavailable", RECORDS_UNREADABLE_MESSAGE, {
        headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
      });
    }
    logServerErrorSafe("decision_log_payment.existing_tx", error);
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  if (existing.length > 0) {
    const row = existing[0]!;
    if (row.api_key_id === auth.ctx.apiKeyId && row.seller_url === body.sellerUrl) {
      return successRecorded(row.decided_at, body.txLower);
    }
    return jsonError(409, "transaction_already_used", DECISION_LOG_PAYMENT_MESSAGE.transaction_already_used);
  }

  let listings: CeloListingRow[];
  try {
    listings = await deps.loadCeloListings(body.sellerUrl);
  } catch (error) {
    logServerErrorSafe("decision_log_payment.listings", error);
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  const filtered = listings.filter((l) => l.canonicalUrl === body.sellerUrl);
  const methodResolved = resolveCeloListingsForMethod(filtered, body.method);
  if (!methodResolved.ok) {
    if (methodResolved.error === "invalid_method") {
      return jsonError(400, "invalid_method", DECISION_LOG_PAYMENT_MESSAGE.invalid_method);
    }
    return jsonError(422, "payment_not_matched", DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched, {
      field: "listing",
    });
  }

  const listingAccepts = methodResolved.listings.flatMap((l) => l.accepts);
  if (listingAccepts.length === 0) {
    return jsonError(422, "payment_not_matched", DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched, {
      field: "listing",
    });
  }

  let movement: ChainMovement;
  try {
    movement = await deps.readChain(body.transaction);
  } catch {
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  const chainCheck = classifyChainMovement(movement);
  if (!chainCheck.ok) {
    return jsonError(chainCheck.status, chainCheck.error, chainCheck.message, {
      ...(chainCheck.field ? { field: chainCheck.field } : {}),
      ...(chainCheck.status === 503
        ? { headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) } }
        : {}),
    });
  }

  const match = firstAcceptMatchField(listingAccepts, {
    to: chainCheck.movement.to,
    asset: chainCheck.movement.asset,
    amount: chainCheck.movement.amount,
  });
  if (!match.ok) {
    return jsonError(422, "payment_not_matched", DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched, {
      field: match.field,
    });
  }

  const proof: PaymentProof = {
    found: true,
    network: DECISION_LOG_CHAIN,
    tx: body.txLower,
    block: chainCheck.movement.block,
    from: null,
    to: chainCheck.movement.to,
    asset: chainCheck.movement.asset,
    amount: chainCheck.movement.amount,
    status: "confirmed",
    explorer: null,
    as_of: (deps.now ?? (() => new Date()))().toISOString(),
  };
  const blockLooked = await deps.blockTime(proof);
  if (blockLooked === null) {
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }

  try {
    return await recordPaymentTx(db, auth.ctx.apiKeyId, body, chainCheck.movement.to!, blockLooked);
  } catch (error) {
    if (isLockUnavailable(error)) {
      return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
        headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
      });
    }
    logServerErrorSafe("decision_log_payment.write", error);
    return jsonError(503, "temporarily_unavailable", DECISION_LOG_PAYMENT_MESSAGE.temporarily_unavailable, {
      headers: { "Retry-After": String(DECISION_LOG_PAYMENT_RETRY_UNAVAILABLE_S) },
    });
  }
}

type SqlExecutor = { execute: (q: string | SQLWrapper) => Promise<unknown> };

async function runPaymentWrite(
  executor: SqlExecutor,
  apiKeyId: string,
  body: ParsedPaymentBody,
  paymentPayTo: string,
  blockIso: string,
): Promise<Response> {
  await executor.execute(sql`SET LOCAL lock_timeout = '3s'`);
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${body.txLower}, 0))`);

  const consented = rowsOf<{ ok: number }>(
    await executor.execute(sql`
      SELECT 1 AS ok FROM decision_log_consents
      WHERE api_key_id = ${apiKeyId}::uuid AND chain = ${DECISION_LOG_CHAIN}
      FOR SHARE
    `),
  );
  if (consented.length === 0) {
    return jsonError(403, "no_agreement", DECISION_LOG_PAYMENT_MESSAGE.no_agreement);
  }

  const again = rowsOf<{ id: string; api_key_id: string; seller_url: string; decided_at: string }>(
    await executor.execute(sql`
      SELECT id::text AS id, api_key_id::text AS api_key_id, seller_url, decided_at::text AS decided_at
      FROM decision_log_entries
      WHERE lower(tx_hash) = ${body.txLower}
      LIMIT 1
    `),
  );
  if (again.length > 0) {
    const row = again[0]!;
    if (row.api_key_id === apiKeyId && row.seller_url === body.sellerUrl) {
      return successRecorded(row.decided_at, body.txLower);
    }
    return jsonError(409, "transaction_already_used", DECISION_LOG_PAYMENT_MESSAGE.transaction_already_used);
  }

  const candidates = rowsOf<EntryRow>(
    await executor.execute(sql`
      SELECT id::text AS id, decided_at::text AS decided_at, pay_to, tx_hash, seller_url, api_key_id::text AS api_key_id
      FROM decision_log_entries
      WHERE api_key_id = ${apiKeyId}::uuid
        AND seller_url = ${body.sellerUrl}
        AND chain = ${DECISION_LOG_CHAIN}
      FOR UPDATE
    `),
  );

  const picked = pickEntryCandidate(candidates, blockIso, paymentPayTo);
  if (picked === "pay_to_mismatch") {
    return jsonError(422, "payment_not_matched", DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched, {
      field: "pay_to",
    });
  }
  if (picked === null) {
    const windowRows = candidates.filter((r) => blockTimeInDecisionWindow(new Date(r.decided_at), blockIso));
    const withPay = windowRows.filter((r) => {
      if (!r.pay_to || r.pay_to.trim() === "") return true;
      return normalizeAddress(r.pay_to) === normalizeAddress(paymentPayTo);
    });
    if (withPay.some((r) => r.tx_hash !== null)) {
      return jsonError(409, "decision_already_recorded", DECISION_LOG_PAYMENT_MESSAGE.decision_already_recorded);
    }
    if (windowRows.length > 0 && withPay.length === 0) {
      return jsonError(422, "payment_not_matched", DECISION_LOG_PAYMENT_MESSAGE.payment_not_matched, {
        field: "pay_to",
      });
    }
    return jsonError(404, "no_decision", DECISION_LOG_PAYMENT_MESSAGE.no_decision);
  }

  const updated = rowsOf<{ decided_at: string }>(
    await executor.execute(sql`
      UPDATE decision_log_entries
      SET tx_hash = ${body.txLower}
      WHERE id = ${picked.id}::uuid AND tx_hash IS NULL
      RETURNING decided_at::text AS decided_at
    `),
  );
  if (updated.length === 0) {
    const reread = rowsOf<EntryRow>(
      await executor.execute(sql`
        SELECT id::text AS id, decided_at::text AS decided_at, pay_to, tx_hash, seller_url, api_key_id::text AS api_key_id
        FROM decision_log_entries
        WHERE api_key_id = ${apiKeyId}::uuid AND seller_url = ${body.sellerUrl}
      `),
    );
    const retry = pickEntryCandidate(reread, blockIso, paymentPayTo);
    if (reread.some((r) => blockTimeInDecisionWindow(new Date(r.decided_at), blockIso) && r.tx_hash)) {
      return jsonError(409, "decision_already_recorded", DECISION_LOG_PAYMENT_MESSAGE.decision_already_recorded);
    }
    if (retry && retry !== "pay_to_mismatch") {
      const u2 = rowsOf<{ decided_at: string }>(
        await executor.execute(sql`
          UPDATE decision_log_entries SET tx_hash = ${body.txLower}
          WHERE id = ${retry.id}::uuid AND tx_hash IS NULL
          RETURNING decided_at::text AS decided_at
        `),
      );
      if (u2.length > 0) return successRecorded(u2[0]!.decided_at, body.txLower);
    }
    return jsonError(409, "decision_already_recorded", DECISION_LOG_PAYMENT_MESSAGE.decision_already_recorded);
  }
  return successRecorded(updated[0]!.decided_at, body.txLower);
}

async function recordPaymentTx(
  db: NonNullable<ReturnType<typeof getDb>>,
  apiKeyId: string,
  body: ParsedPaymentBody,
  paymentPayTo: string,
  blockIso: string,
): Promise<Response> {
  const pg = db as PostgresJsDatabase<typeof schema>;
  if (typeof pg.transaction === "function") {
    return pg.transaction(async (tx) => runPaymentWrite(tx, apiKeyId, body, paymentPayTo, blockIso));
  }
  return runPaymentWrite(db as NeonHttpDatabase<typeof schema>, apiKeyId, body, paymentPayTo, blockIso);
}

/** 掲載行から Celo の accept だけを抜く（試験と本番 deps が共有）。 */
export function celoAcceptsFromRaw(rawAccepts: unknown, rowMethod: string, canonicalUrl: string): CeloListingRow | null {
  const method = normalizeListingMethod(rowMethod);
  const accepts: CeloListingRow["accepts"] = [];
  if (Array.isArray(rawAccepts)) {
    for (const item of rawAccepts) {
      const d = declaredFromAccept(item);
      if (!d || d.network.toLowerCase() !== DECISION_LOG_CHAIN) continue;
      const amount = amountFromAcceptRaw(item);
      if (amount === null) continue;
      accepts.push({ payTo: d.pay_to, asset: d.asset, amount });
    }
  }
  if (accepts.length === 0) return null;
  const seller = decisionLogSellerUrl(canonicalUrl);
  if (!seller) return null;
  return { method, canonicalUrl: seller, accepts };
}

export function productionReadChain(tx: string, readers?: PaymentProofReaders) {
  const chain = evmChainFor(DECISION_LOG_CHAIN);
  if (!chain) return Promise.resolve({ state: "unavailable" as const, block: null, from: null, to: null, asset: null, amount: null });
  return readPaymentOnChain({ kind: "evm", caip: DECISION_LOG_CHAIN, chain }, tx, null, readers, {
    allAcceptedAssets: true,
  });
}
