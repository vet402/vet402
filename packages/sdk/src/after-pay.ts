/**
 * After you paid an x402 seller from your own wallet: check the payment later and get a refund basis to send the seller.
 *
 * `vet402AfterPay` posts the transaction (or the seller's PAYMENT-RESPONSE header) to vet402's keyless
 * `POST /api/v1/after-pay`. vet402 reads the transaction on its chain and compares the chain, asset and recipient with
 * each payTo its catalog lists for that URL and method (each listing row, one per chain, and each entry of its accepts).
 * It adds vet402's own paid-request counts for that listing (delivery.counts_scope says whether they are from the paid chain
 * alone or from any chain), and returns an English summary
 * the payer can send the seller. It never signs, never pays and needs no API key.
 *
 * Credential-like query parameters are removed from `url` before it leaves the process (same rule as the guard).
 */
import { clientIdentityHeaders } from "./user-agent.js";
import { urlForVet402Lookup } from "./vet402-resource-check.js";

const DEFAULT_API = "https://vet402.com/api/v1";
const DEFAULT_TIMEOUT_MS = 20_000;

export type Vet402AfterPayInput =
  | {
      /** CAIP-2 network, for example "eip155:8453". */
      network: string;
      /** Transaction hash on that network. */
      transaction: string;
      paymentResponse?: undefined;
      /** The wallet that paid. When set, vet402 reads the transfer from this wallet in the transaction. */
      payer?: string;
      /** The https URL you paid. Without it vet402 looks the transaction up in its own index. */
      url?: string;
      method?: string;
    }
  | {
      /** The seller's PAYMENT-RESPONSE header (base64 JSON). */
      paymentResponse: string;
      network?: undefined;
      transaction?: undefined;
      payer?: string;
      url?: string;
      method?: string;
    };

export type Vet402AfterPayOptions = {
  apiBase?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal | null;
  timeoutMs?: number;
};

export type Vet402AfterPayResult = {
  type: "after_pay.v1";
  payment: {
    found: boolean;
    network: string;
    tx: string;
    block: string | null;
    from: string | null;
    to: string | null;
    asset: string | null;
    amount: string | null;
    status: "confirmed" | "failed" | "not_found" | "unsupported_network";
    explorer: string | null;
    as_of: string;
  };
  payee: {
    status: "match" | "payee_match_asset_unverified" | "mismatch" | "no_listing" | "no_declaration" | "not_checked";
    paid_to: string | null;
    listing: {
      url: string;
      method: string;
      declared_pay_to: string | null;
      catalog_status: "listed" | "delisted" | "unknown";
      matched_by: "url" | "settlement_index" | "payee_index";
    } | null;
    listings_checked: number;
    declared_pay_tos: string[];
    declared_pay_tos_total: number;
    listings_declaring_paid_to: number | null;
  };
  delivery: {
    status: "delivered" | "not_delivered" | "mixed" | "no_settled_record" | "no_record_in_active_listings" | "not_checked";
    window_days: number;
    network: string | null;
    counts_scope: "paid_chain" | "all_chains" | null;
    purchase_networks: string[];
    paid_attempts_30d: number | null;
    delivered_30d: number | null;
    settled_not_delivered_30d: number | null;
    delivery_rate_band_30d: string | null;
    last_delivered_at_30d: string | null;
    record_url: string | null;
    note: string | null;
  };
  refund_basis: { grounds: string[]; summary: string };
  as_of: string;
  documentation: string;
};

export class Vet402AfterPayError extends Error {
  readonly status: number | null;
  readonly code: string;
  constructor(code: string, status: number | null, message: string) {
    super(message);
    this.name = "Vet402AfterPayError";
    this.code = code;
    this.status = status;
  }
}

function apiRoot(base?: string): string {
  const raw = base ?? (typeof process !== "undefined" ? process.env?.VET402_API_URL : undefined) ?? DEFAULT_API;
  const trimmed = raw.replace(/\/$/, "");
  return trimmed.endsWith("/api/v1") ? trimmed : `${trimmed.replace(/\/api\/v1$/, "")}/api/v1`;
}

const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;

export async function vet402AfterPay(
  input: Vet402AfterPayInput,
  options: Vet402AfterPayOptions = {},
): Promise<Vet402AfterPayResult> {
  const body: Record<string, string> = {};
  if (typeof input.paymentResponse === "string") {
    body.paymentResponse = input.paymentResponse;
  } else {
    body.network = input.network;
    body.transaction = input.transaction;
  }
  if (input.payer) body.payer = input.payer;
  if (input.url) {
    const cleaned = urlForVet402Lookup(input.url);
    if (!cleaned) throw new Vet402AfterPayError("invalid_url", null, "url must be the absolute https URL you paid.");
    body.url = cleaned;
  }
  if (input.method) body.method = input.method.toUpperCase();

  const doFetch = options.fetch ?? fetch;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("vet402_after_pay_timeout")), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => timeout.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let response: Response;
  try {
    response = await doFetch(`${apiRoot(options.apiBase)}/after-pay`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...clientIdentityHeaders() },
      body: JSON.stringify(body),
      signal: timeout.signal,
    });
  } catch {
    throw new Vet402AfterPayError("unreachable", null, "vet402 could not be reached for the after-pay check.");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  if (!response.ok) {
    const raw = json && typeof json === "object" ? (json as Record<string, unknown>).error : undefined;
    const code = typeof raw === "string" && SAFE_CODE_RE.test(raw) ? raw : "http_error";
    throw new Vet402AfterPayError(code, response.status, `vet402 after-pay returned HTTP ${response.status} (${code}).`);
  }
  if (!json || typeof json !== "object" || (json as Record<string, unknown>).type !== "after_pay.v1") {
    throw new Vet402AfterPayError("invalid_response", response.status, "vet402 after-pay returned an unexpected body.");
  }
  return json as Vet402AfterPayResult;
}

// ---------------------------------------------------------------- wallet month and refund basis (2026-12-08)

export type Vet402PaymentVerdict = "delivered" | "not_delivered" | "undetermined";

export type Vet402AfterPayWalletInput = {
  /** The wallet address that paid. */
  wallet: string;
  /** CAIP-2 network. Required for a non-EVM wallet. Without it an EVM wallet is read on every EVM chain vet402 indexes. */
  network?: string;
  /** UTC calendar month, "YYYY-MM". Default the current month. */
  month?: string;
  /** Payments listed (1 to 500). Totals count every row read. */
  limit?: number;
};

export type Vet402AfterPayWalletResult = {
  type: "wallet_month.v1";
  wallet: string;
  networks: string[];
  month: string;
  period: { from: string; to: string };
  coverage: {
    status: "complete" | "partial" | "not_kept";
    tx_rows_from: string;
    counts_only_from: string;
    counts_only_to: string;
    not_kept_before: string;
    indexed_payments_only: true;
    note: string;
  };
  totals: {
    payments: number;
    rows_read: number;
    truncated: boolean;
    delivered: number;
    not_delivered: number;
    undetermined: number;
    amount_by_asset: { network: string; asset: string | null; amount: string }[];
    counts_only_payments: number | null;
    counts_only_days: number | null;
  };
  payments: {
    network: string;
    tx: string;
    at: string;
    paid_to: string | null;
    asset: string | null;
    amount: string | null;
    url: string | null;
    method: string | null;
    attribution: string;
    /** delivered / not_delivered only when vet402 made this payment itself and saw the response. */
    verdict: Vet402PaymentVerdict;
    verdict_reason: string;
    verdict_detail: string | null;
    /** vet402's own paid requests to that listing in the last 30 days. Not a verdict on this payment. */
    listing_record: string;
    evidence: { explorer: string | null; listing_record_url: string | null; receipt_url: string | null };
  }[];
  note: string;
  as_of: string;
  documentation: string;
};

export type Vet402RefundBasisResult = {
  type: "refund_basis.v1";
  payment: {
    status: Vet402AfterPayResult["payment"]["status"];
    network: string;
    tx: string;
    block: string | null;
    payer: string | null;
    paid_to: string | null;
    asset: string | null;
    amount: string | null;
  };
  listing: { url: string | null; method: string | null; payee_status: Vet402AfterPayResult["payee"]["status"]; declared_pay_to: string | null };
  this_payment: {
    verdict: Vet402PaymentVerdict;
    reason: string;
    detail: string | null;
    observed_by: "vet402_own_purchase" | null;
    observed_at: string | null;
    http_status: number | null;
    /** When vet402 fetched the result URL after a 202 and found the job complete. */
    result_fetched_at: string | null;
  };
  listing_record: {
    status: Vet402AfterPayResult["delivery"]["status"];
    window_days: number;
    counts_scope: "paid_chain" | "all_chains" | null;
    paid_attempts_30d: number | null;
    delivered_30d: number | null;
    settled_not_delivered_30d: number | null;
    note: string | null;
  };
  grounds: string[];
  evidence: { kind: "chain_transaction" | "listing_delivery_record" | "vet402_purchase_receipt"; url: string }[];
  /** English the payer can send the seller. When the verdict is undetermined it does not say the payment was not delivered. */
  statement: string;
  as_of: string;
  documentation: string;
};

async function callVet402(
  label: string,
  path: string,
  init: { method: "GET" | "POST"; body?: string },
  expectType: string,
  options: Vet402AfterPayOptions,
): Promise<unknown> {
  const doFetch = options.fetch ?? fetch;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("vet402_after_pay_timeout")), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => timeout.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let response: Response;
  try {
    response = await doFetch(`${apiRoot(options.apiBase)}${path}`, {
      method: init.method,
      headers: {
        accept: "application/json",
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...clientIdentityHeaders(),
      },
      body: init.body,
      signal: timeout.signal,
    });
  } catch {
    throw new Vet402AfterPayError("unreachable", null, `vet402 could not be reached for the ${label}.`);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  if (!response.ok) {
    const raw = json && typeof json === "object" ? (json as Record<string, unknown>).error : undefined;
    const code = typeof raw === "string" && SAFE_CODE_RE.test(raw) ? raw : "http_error";
    throw new Vet402AfterPayError(code, response.status, `vet402 ${label} returned HTTP ${response.status} (${code}).`);
  }
  if (!json || typeof json !== "object" || (json as Record<string, unknown>).type !== expectType) {
    throw new Vet402AfterPayError("invalid_response", response.status, `vet402 ${label} returned an unexpected body.`);
  }
  return json;
}

/**
 * The payments from your wallet that vet402's index holds for one UTC month (GET /api/v1/after-pay/wallet), with
 * delivered / not_delivered / undetermined counts. A payment is undetermined unless vet402 made it itself and saw the response.
 * Keyless. Never signs, never pays.
 */
export async function vet402AfterPayWallet(
  input: Vet402AfterPayWalletInput,
  options: Vet402AfterPayOptions = {},
): Promise<Vet402AfterPayWalletResult> {
  const qs = new URLSearchParams({ wallet: input.wallet });
  if (input.network) qs.set("network", input.network);
  if (input.month) qs.set("month", input.month);
  if (input.limit !== undefined) qs.set("limit", String(input.limit));
  return (await callVet402("after-pay wallet report", `/after-pay/wallet?${qs.toString()}`, { method: "GET" }, "wallet_month.v1", options)) as Vet402AfterPayWalletResult;
}

/**
 * The refund basis for one payment (POST /api/v1/after-pay/refund-basis): the transaction, recipient, URL, this payment's verdict,
 * evidence URLs and an English statement for the seller. Same input as vet402AfterPay. vet402 does not refund anything.
 */
export async function vet402RefundBasis(
  input: Vet402AfterPayInput,
  options: Vet402AfterPayOptions = {},
): Promise<Vet402RefundBasisResult> {
  const body: Record<string, string> = {};
  if (typeof input.paymentResponse === "string") {
    body.paymentResponse = input.paymentResponse;
  } else {
    body.network = input.network;
    body.transaction = input.transaction;
  }
  if (input.payer) body.payer = input.payer;
  if (input.url) {
    const cleaned = urlForVet402Lookup(input.url);
    if (!cleaned) throw new Vet402AfterPayError("invalid_url", null, "url must be the absolute https URL you paid.");
    body.url = cleaned;
  }
  if (input.method) body.method = input.method.toUpperCase();
  return (await callVet402("refund basis", "/after-pay/refund-basis", { method: "POST", body: JSON.stringify(body) }, "refund_basis.v1", options)) as Vet402RefundBasisResult;
}
