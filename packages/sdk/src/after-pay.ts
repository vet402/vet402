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
