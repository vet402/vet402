// ============================================================
// cdpConfigured、VerifyResult、SettleResult、SettleOutcome、MergeOptions、mergePayload、verifyPayment、settlePayment、ほか 1 個 を export する。
// 入口: cdpConfigured、VerifyResult、SettleResult、SettleOutcome、MergeOptions、mergePayload、verifyPayment、settlePayment、payerOf。
// ============================================================
import { isAddress, getAddress } from "viem";
import { cdpJwt } from "./cdp-jwt";
import {
  paymentRequired,
  paymentRequirements,
  type BasePaymentPayload,
  type BaseUsdcPaymentRequirements,
} from "./base-usdc";

const CDP_BASE = "https://api.cdp.coinbase.com/platform/v2/x402";
const FACILITATOR_TIMEOUT_MS = 15_000;
const CDP_HOST = "api.cdp.coinbase.com";

export function cdpConfigured(): boolean {
  return !!(process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET);
}

export type VerifyResult = { isValid: boolean; invalidReason?: string; payer?: string };
export type SettleResult = { success: boolean; errorReason?: string; transaction: string; network?: string; payer?: string; amount?: string };

type FacilitatorReply<T> = { ok: boolean; status: number; body: T | null; headers: Headers };

export type SettleOutcome =
  | { kind: "settled"; result: SettleResult; bazaarStatus?: string }
  | { kind: "failed"; result: SettleResult }
  | { kind: "unknown"; detail: string };

function bearer(path: "/platform/v2/x402/verify" | "/platform/v2/x402/settle"): string {
  return cdpJwt({
    keyId: process.env.CDP_API_KEY_ID!,
    keySecret: process.env.CDP_API_KEY_SECRET!,
    method: "POST",
    host: CDP_HOST,
    path,
  });
}

/**
 * bazaar: false drops any Bazaar extension. discovery: the route's own resource and
 * Bazaar doc. Neither touches the payment requirements (payTo, amount, network),
 * which are sent separately.
 *
 * The payer's own `resource` is never forwarded. The standard client echoes the
 * resource of the 402, and CDP /verify answers without a verdict when its
 * description is longer than 500 characters. 2026-12-23: a longer 402 text made
 * every purchase of the seller plan and Pro fail with 502 for that reason.
 */
export type MergeOptions = { bazaar?: boolean; discovery?: { resource: unknown; bazaar: unknown } };

export function mergePayload(payment: BasePaymentPayload, resourceUrl: string, options: MergeOptions = {}): BasePaymentPayload {
  const attachBazaar = options.bazaar !== false;
  const out: BasePaymentPayload = { ...payment };
  if (options.discovery) {
    out.resource = options.discovery.resource;
    out.extensions = { ...((out.extensions ?? {}) as Record<string, unknown>), bazaar: options.discovery.bazaar };
    return out;
  }
  // Default (RWA Base route): the RWA resource and Bazaar metadata of this server.
  // Routes with no listing pass bazaar: false.
  if (!attachBazaar) {
    // Drop any Bazaar extension a payer adds, so a payment cannot list this route.
    const { bazaar: _dropped, ...rest } = (out.extensions ?? {}) as Record<string, unknown>;
    void _dropped;
    out.extensions = rest as BasePaymentPayload["extensions"];
    out.resource = { url: resourceUrl, description: "vet402 purchase", mimeType: "application/json" };
    return out;
  }
  const doc = paymentRequired(resourceUrl);
  out.resource = doc.resource;
  out.extensions = { ...((out.extensions ?? {}) as Record<string, unknown>), bazaar: doc.extensions.bazaar };
  return out;
}

function decodeExtensionResponses(headers: Headers): { bazaar?: { status?: string } } | null {
  const raw = headers.get("EXTENSION-RESPONSES");
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

async function cdpPost<T>(
  path: "verify" | "settle",
  payment: BasePaymentPayload,
  resourceUrl: string,
  fetchImpl: typeof fetch,
  requirements: BaseUsdcPaymentRequirements,
  merge: MergeOptions = {},
): Promise<FacilitatorReply<T>> {
  const jwtPath = path === "verify" ? "/platform/v2/x402/verify" : "/platform/v2/x402/settle";
  const token = bearer(jwtPath);
  const merged = mergePayload(payment, resourceUrl, merge);
  const res = await fetchImpl(`${CDP_BASE}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ x402Version: 2, paymentPayload: merged, paymentRequirements: requirements }),
    signal: AbortSignal.timeout(FACILITATOR_TIMEOUT_MS),
  });
  const text = await res.text();
  let body: T | null = null;
  try {
    body = JSON.parse(text) as T;
  } catch {
    body = null;
  }
  return { ok: res.ok, status: res.status, body, headers: res.headers };
}

export async function verifyPayment(
  payment: BasePaymentPayload,
  resourceUrl: string,
  fetchImpl: typeof fetch = fetch,
  requirements: BaseUsdcPaymentRequirements = paymentRequirements(),
  merge: MergeOptions = {},
): Promise<VerifyResult> {
  const r = await cdpPost<VerifyResult>("verify", payment, resourceUrl, fetchImpl, requirements, merge);
  if (!r.body || typeof r.body.isValid !== "boolean") throw new Error(`facilitator /verify ${r.status}`);
  return { ...r.body, isValid: r.ok && r.body.isValid === true };
}

export async function settlePayment(
  payment: BasePaymentPayload,
  resourceUrl: string,
  fetchImpl: typeof fetch = fetch,
  requirements: BaseUsdcPaymentRequirements = paymentRequirements(),
  merge: MergeOptions = {},
): Promise<SettleOutcome> {
  let r: FacilitatorReply<SettleResult>;
  try {
    r = await cdpPost<SettleResult>("settle", payment, resourceUrl, fetchImpl, requirements, merge);
  } catch (err) {
    return { kind: "unknown", detail: err instanceof Error ? err.name : "error" };
  }
  const ext = decodeExtensionResponses(r.headers);
  const bazaarStatus = typeof ext?.bazaar?.status === "string" ? ext.bazaar.status : undefined;
  const b = r.body;
  const hasTx = !!b && typeof b.transaction === "string" && /^0x[0-9a-fA-F]{64}$/.test(b.transaction);
  if (r.ok && b && b.success === true && hasTx) return { kind: "settled", result: b, bazaarStatus };
  if (r.ok && b && b.success === false && !hasTx) return { kind: "failed", result: b };
  return { kind: "unknown", detail: `status ${r.status}` };
}

export function payerOf(v: { payer?: string }): string | null {
  return v.payer && isAddress(v.payer) ? getAddress(v.payer) : null;
}